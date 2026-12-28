import type { Locator, Page } from 'playwright-core';

export interface SnapshotElementRef {
  ref: string;
  role: string;
  tag: string;
  type?: string;
  label: string;
  selector: string;
  href?: string;
  value?: string;
  placeholder?: string;
  box?: { x: number; y: number; width: number; height: number };
}

export interface BrowserSnapshotResult {
  url: string;
  title: string;
  text: string;
  treeText: string;
  elements: SnapshotElementRef[];
  inputs: Array<{ ref: string; selector: string; type: string; name: string; placeholder: string }>;
  buttons: Array<{ ref: string; selector: string; text: string }>;
}

export interface BrowserTargetInspection {
  tag: string;
  role: string;
  inputType: string;
  label: string;
  href: string | null;
  inForm: boolean;
  isFormSubmit: boolean;
  isCanvasOrMedia: boolean;
  riskTier: 'FINANCIAL' | 'DESTRUCTIVE' | 'EXTERNAL_SIDE_EFFECT';
  benignEligible: boolean;
  reason: string;
  box: { x: number; y: number; width: number; height: number } | null;
  ref: string | null;
}

const FINANCIAL_LABEL_RE =
  /\b(checkout|place\s*order|pay\s*now|complete\s*purchase|buy\s*now|confirm\s*payment|submit\s*order|authorize\s*payment|transfer\s*funds|wire\s*transfer|send\s*money|send\s*payment|zelle|venmo|ach\s*transfer|make(?:\s+a\s+|\s*)payment|pay\s*bill|confirm\s*transfer|withdraw|deposit\s*funds|trade|buy\s*shares|sell\s*shares)\b/i;

const DESTRUCTIVE_LABEL_RE =
  /\b(delete|remove|close\s*account|terminate|cancel\s*subscription|permanently\s*delete|wipe|erase|purge|revoke|destroy|deactivate)\b/i;

const ACTION_SUBMIT_LABEL_RE =
  /\b(submit|send|post|publish|tweet|reply|comment|confirm|approve|sign\s*in|log\s*in|login|sign\s*up|register|create\s*account|save\s*changes|update\s*settings|apply\s*changes|grant|authorize|disconnect|export\s*keys|order|purchase|donate|subscribe)\b/i;

const CANVAS_OR_MEDIA_TAGS = new Set(['canvas', 'iframe', 'embed', 'object', 'video']);
const BENIGN_ROLES = new Set([
  'link',
  'tab',
  'menuitem',
  'option',
  'treeitem',
  'switch',
  'checkbox',
  'radio',
  'combobox',
]);

interface RawDomElementInfo {
  found: boolean;
  tag: string;
  role: string;
  inputType: string;
  buttonType: string;
  label: string;
  href: string | null;
  inForm: boolean;
  hasFormAttr: boolean;
  box: { x: number; y: number; width: number; height: number } | null;
}

export function classifyDomElementInfo(
  info: RawDomElementInfo,
  ref: string | null = null,
): BrowserTargetInspection {
  if (!info.found) {
    return {
      tag: 'unknown',
      role: 'unknown',
      inputType: '',
      label: '',
      href: null,
      inForm: false,
      isFormSubmit: false,
      isCanvasOrMedia: true,
      riskTier: 'EXTERNAL_SIDE_EFFECT',
      benignEligible: false,
      reason: 'Target element could not be inspected; requires approval.',
      box: null,
      ref,
    };
  }

  const tag = info.tag.toLowerCase();
  const role = info.role.toLowerCase();
  const inputType = info.inputType.toLowerCase();
  const buttonType = info.buttonType.toLowerCase();
  const label = info.label.trim();
  const href = info.href ? info.href.trim() : null;
  const isFormSubmit =
    (tag === 'input' && (inputType === 'submit' || inputType === 'image')) ||
    (tag === 'button' && (info.inForm || info.hasFormAttr) && (buttonType === '' || buttonType === 'submit'));

  const base = {
    tag,
    role,
    inputType,
    label,
    href,
    inForm: info.inForm,
    isFormSubmit,
    box: info.box,
    ref,
  };

  if (FINANCIAL_LABEL_RE.test(label) || (href && FINANCIAL_LABEL_RE.test(href))) {
    return {
      ...base,
      isCanvasOrMedia: CANVAS_OR_MEDIA_TAGS.has(tag),
      riskTier: 'FINANCIAL',
      benignEligible: false,
      reason: `Financial action detected ("${label || href}").`,
    };
  }

  if (DESTRUCTIVE_LABEL_RE.test(label)) {
    return {
      ...base,
      isCanvasOrMedia: CANVAS_OR_MEDIA_TAGS.has(tag),
      riskTier: 'DESTRUCTIVE',
      benignEligible: false,
      reason: `Destructive action detected ("${label}").`,
    };
  }

  if (CANVAS_OR_MEDIA_TAGS.has(tag)) {
    return {
      ...base,
      isCanvasOrMedia: true,
      riskTier: 'EXTERNAL_SIDE_EFFECT',
      benignEligible: false,
      reason: `Uninspectable <${tag}> target always requires operator approval.`,
    };
  }

  if (isFormSubmit) {
    return {
      ...base,
      isCanvasOrMedia: false,
      riskTier: 'EXTERNAL_SIDE_EFFECT',
      benignEligible: false,
      reason: `Form submit button ("${label || tag}") requires approval.`,
    };
  }

  if (label && ACTION_SUBMIT_LABEL_RE.test(label)) {
    return {
      ...base,
      isCanvasOrMedia: false,
      riskTier: 'EXTERNAL_SIDE_EFFECT',
      benignEligible: false,
      reason: `Action/submit label ("${label}") requires approval.`,
    };
  }

  if (href && /^(mailto:|tel:|javascript:)/i.test(href)) {
    return {
      ...base,
      isCanvasOrMedia: false,
      riskTier: 'EXTERNAL_SIDE_EFFECT',
      benignEligible: false,
      reason: `Special link scheme (${href.split(':')[0]}:) requires approval.`,
    };
  }

  const isBenignNavOrControl =
    (tag === 'a' && Boolean(href)) ||
    tag === 'summary' ||
    tag === 'label' ||
    BENIGN_ROLES.has(role) ||
    ((tag === 'button' || role === 'button') && !isFormSubmit) ||
    (tag === 'input' && (inputType === 'checkbox' || inputType === 'radio' || inputType === 'button'));

  if (isBenignNavOrControl) {
    return {
      ...base,
      isCanvasOrMedia: false,
      riskTier: 'EXTERNAL_SIDE_EFFECT',
      benignEligible: true,
      reason: `Verified benign ${role || tag} control ("${label || href || tag}").`,
    };
  }

  return {
    ...base,
    isCanvasOrMedia: false,
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    benignEligible: false,
    reason: `Unclassified <${tag}> element fails closed and requires approval.`,
  };
}

export function classifyActionRisk(label: string): {
  isHighRisk: boolean;
  tier: 'FINANCIAL' | 'DESTRUCTIVE' | 'EXTERNAL_SIDE_EFFECT';
} {
  const cleaned = label.trim();
  if (FINANCIAL_LABEL_RE.test(cleaned)) {
    return { isHighRisk: true, tier: 'FINANCIAL' };
  }
  if (DESTRUCTIVE_LABEL_RE.test(cleaned)) {
    return { isHighRisk: true, tier: 'DESTRUCTIVE' };
  }
  if (ACTION_SUBMIT_LABEL_RE.test(cleaned)) {
    return { isHighRisk: true, tier: 'EXTERNAL_SIDE_EFFECT' };
  }
  return { isHighRisk: false, tier: 'EXTERNAL_SIDE_EFFECT' };
}

export function isHighRiskActionLabel(label: string): boolean {
  return classifyActionRisk(label).isHighRisk;
}

/**
 * Captures a rich accessibility-oriented snapshot with stable `data-cc-ref="e1..eN"` attributes.
 * Uses a raw JavaScript string inside `page.evaluate` so esbuild/tsx never injects `__name()`
 * helpers into the Chromium execution context.
 */
export async function captureSnapshotWithRefs(page: Page): Promise<BrowserSnapshotResult> {
  const raw = (await page.evaluate(`(() => {
    const prev = document.querySelectorAll('[data-cc-ref]');
    for (let i = 0; i < prev.length; i++) {
      prev[i].removeAttribute('data-cc-ref');
    }

    const isVisible = (el) => {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      return true;
    };

    const escapeAttr = (v) => String(v || '').replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"');

    const pickSelector = (el) => {
      if (el.id) return '#' + CSS.escape(el.id);
      const name = el.getAttribute('name');
      if (name) return el.tagName.toLowerCase() + '[name="' + escapeAttr(name) + '"]';
      const testId = el.getAttribute('data-testid');
      if (testId) return '[data-testid="' + escapeAttr(testId) + '"]';
      const aria = el.getAttribute('aria-label');
      if (aria) return '[aria-label="' + escapeAttr(aria) + '"]';
      if (el.tagName === 'INPUT' && el.type === 'submit') return 'input[type="submit"]';
      if (el.tagName === 'BUTTON' && el.getAttribute('type') === 'submit') return 'button[type="submit"]';
      return el.tagName.toLowerCase();
    };

    const getRole = (el) => {
      const explicit = el.getAttribute('role');
      if (explicit) return explicit;
      const tag = el.tagName.toLowerCase();
      if (tag === 'a') return 'link';
      if (tag === 'button') return 'button';
      if (tag === 'select') return 'combobox';
      if (tag === 'textarea') return 'textbox';
      if (tag === 'input') {
        const t = (el.type || 'text').toLowerCase();
        if (t === 'submit' || t === 'button' || t === 'reset') return 'button';
        if (t === 'checkbox') return 'checkbox';
        if (t === 'radio') return 'radio';
        return 'textbox';
      }
      return tag;
    };

    const getLabel = (el) => {
      const aria = el.getAttribute('aria-label');
      if (aria && aria.trim()) return aria.trim().slice(0, 100);
      const lbl = el.id ? document.querySelector('label[for="' + CSS.escape(el.id) + '"]') : null;
      if (lbl && lbl.textContent && lbl.textContent.trim()) return lbl.textContent.replace(/\\s+/g, ' ').trim().slice(0, 100);
      const txt = (el.innerText || el.value || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || '').replace(/\\s+/g, ' ').trim();
      return txt.slice(0, 100);
    };

    const candidates = document.querySelectorAll(
      'a[href], button, input, select, textarea, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="combobox"], [contenteditable="true"]'
    );

    const elements = [];
    const inputs = [];
    const buttons = [];
    let counter = 0;

    for (let i = 0; i < candidates.length && counter < 120; i++) {
      const el = candidates[i];
      if (!isVisible(el)) continue;
      const tag = el.tagName.toLowerCase();
      const t = tag === 'input' ? (el.type || 'text').toLowerCase() : undefined;
      if (t === 'hidden') continue;
      counter += 1;
      const ref = 'e' + counter;
      el.setAttribute('data-cc-ref', ref);
      const r = el.getBoundingClientRect();
      const role = getRole(el);
      const label = getLabel(el);
      const selector = pickSelector(el);
      const isPassword = t === 'password';
      const entry = {
        ref,
        role,
        tag,
        type: t,
        label,
        selector,
        href: tag === 'a' ? (el.getAttribute('href') || undefined) : undefined,
        placeholder: el.getAttribute('placeholder') || undefined,
        value: isPassword ? '' : (typeof el.value === 'string' && el.value ? el.value.slice(0, 80) : undefined),
        box: {
          x: Math.round(r.x),
          y: Math.round(r.y),
          width: Math.round(r.width),
          height: Math.round(r.height),
        },
      };
      elements.push(entry);

      if ((tag === 'input' && t !== 'submit' && t !== 'button' && t !== 'reset') || tag === 'textarea' || tag === 'select') {
        if (inputs.length < 30) {
          inputs.push({
            ref,
            selector,
            type: t || tag,
            name: el.getAttribute('name') || '',
            placeholder: el.getAttribute('placeholder') || '',
          });
        }
      } else if (tag === 'button' || (tag === 'input' && (t === 'submit' || t === 'button'))) {
        if (buttons.length < 30) {
          buttons.push({
            ref,
            selector,
            text: label.slice(0, 80),
          });
        }
      }
    }

    const treeLines = elements.slice(0, 100).map((e) => {
      const parts = ['[' + e.ref + ']', e.role];
      if (e.label) parts.push('"' + e.label.replace(/"/g, "'") + '"');
      if (e.type && e.role === 'textbox') parts.push('(' + e.type + ')');
      if (e.href) parts.push('-> ' + e.href.slice(0, 80));
      return parts.join(' ');
    });

    const bodyText = (document.body && document.body.innerText ? document.body.innerText : '')
      .replace(/\\s+/g, ' ')
      .trim()
      .slice(0, 4000);

    return {
      url: window.location.href,
      title: document.title || '',
      text: bodyText,
      treeText: treeLines.join('\\n'),
      elements,
      inputs,
      buttons,
    };
  })()`)) as BrowserSnapshotResult;

  return raw;
}

export async function resolveElementTarget(
  page: Page,
  target: { ref?: string; selector?: string },
  refMap?: Map<string, SnapshotElementRef>,
): Promise<{
  locator: Locator;
  ref: string | null;
  label: string;
  box: { x: number; y: number; width: number; height: number } | null;
  isHighRisk: boolean;
  riskTier: 'FINANCIAL' | 'DESTRUCTIVE' | 'EXTERNAL_SIDE_EFFECT';
}> {
  const cleanRef = target.ref?.trim().replace(/^@/, '');
  const refMeta = cleanRef ? refMap?.get(cleanRef) : undefined;
  let locator: Locator;

  if (cleanRef) {
    const byRef = page.locator(`[data-cc-ref="${cleanRef}"]`).first();
    const count = await byRef.count().catch(() => 0);
    if (count > 0) {
      locator = byRef;
    } else if (refMeta?.selector) {
      locator = page.locator(refMeta.selector).first();
    } else if (target.selector) {
      locator = page.locator(target.selector).first();
    } else {
      throw new Error(`Element ref "${cleanRef}" not found on current page. Call browser_snapshot to refresh refs.`);
    }
  } else if (target.selector?.trim()) {
    locator = page.locator(target.selector.trim()).first();
  } else {
    throw new Error('Either "ref" or "selector" is required to target an element.');
  }

  let label = refMeta?.label ?? target.selector ?? cleanRef ?? 'element';
  let box = refMeta?.box ?? null;
  try {
    const bb = await locator.boundingBox({ timeout: 2500 });
    if (bb) {
      box = { x: Math.round(bb.x), y: Math.round(bb.y), width: Math.round(bb.width), height: Math.round(bb.height) };
    }
    const textInfo = await locator
      .evaluate((el) => {
        const h = el as HTMLElement;
        return (
          h.getAttribute('aria-label') ||
          h.innerText ||
          (h as HTMLInputElement).value ||
          h.getAttribute('title') ||
          ''
        )
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120);
      })
      .catch(() => '');
    if (textInfo) label = textInfo;
  } catch {
    // non-fatal; locator action itself will throw if truly missing
  }

  const risk = classifyActionRisk(label);
  return {
    locator,
    ref: cleanRef ?? null,
    label,
    box,
    isHighRisk: risk.isHighRisk,
    riskTier: risk.tier,
  };
}

export async function inspectLocatorRisk(
  page: Page,
  target: { ref?: string; selector?: string },
  refMap?: Map<string, SnapshotElementRef>,
): Promise<BrowserTargetInspection> {
  try {
    const resolved = await resolveElementTarget(page, target, refMap);
    const info = (await resolved.locator.evaluate((el) => {
      const h = el as HTMLElement;
      const tag = h.tagName ? h.tagName.toLowerCase() : 'unknown';
      const role = h.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : '');
      const inputType = tag === 'input' ? ((h as HTMLInputElement).type || 'text').toLowerCase() : '';
      const buttonType = tag === 'button' ? (h.getAttribute('type') || '').toLowerCase() : '';
      const aria = h.getAttribute('aria-label') || '';
      const escapedId = h.id ? h.id.replace(/\\/g, '\\\\').replace(/"/g, '\\"') : '';
      const labelEl = escapedId ? document.querySelector('label[for="' + escapedId + '"]') : null;
      const rawLabel =
        aria ||
        (labelEl ? labelEl.textContent || '' : '') ||
        h.innerText ||
        (h as HTMLInputElement).value ||
        h.getAttribute('title') ||
        '';
      const r = h.getBoundingClientRect();
      return {
        found: true,
        tag,
        role,
        inputType,
        buttonType,
        label: rawLabel.replace(/\s+/g, ' ').trim().slice(0, 140),
        href: tag === 'a' ? h.getAttribute('href') : null,
        inForm: Boolean(h.closest('form')),
        hasFormAttr: h.hasAttribute('form'),
        box: {
          x: Math.round(r.x),
          y: Math.round(r.y),
          width: Math.round(r.width),
          height: Math.round(r.height),
        },
      };
    })) as RawDomElementInfo;
    return classifyDomElementInfo(info, resolved.ref);
  } catch {
    return classifyDomElementInfo(
      {
        found: false,
        tag: 'unknown',
        role: 'unknown',
        inputType: '',
        buttonType: '',
        label: target.selector || target.ref || '',
        href: null,
        inForm: false,
        hasFormAttr: false,
        box: null,
      },
      target.ref ?? null,
    );
  }
}

/**
 * Inspects the DOM element at viewport point (x, y) using a raw JS string
 * so esbuild/tsx never injects `__name()` helpers into Chromium.
 */
export async function inspectPointTarget(
  page: Page,
  x: number,
  y: number,
): Promise<BrowserTargetInspection> {
  const safeX = Number.isFinite(x) ? Math.round(x) : -1;
  const safeY = Number.isFinite(y) ? Math.round(y) : -1;
  try {
    const info = (await page.evaluate(`(() => {
      const el = document.elementFromPoint(${safeX}, ${safeY});
      if (!el) {
        return { found: false, tag: 'unknown', role: 'unknown', inputType: '', buttonType: '', label: '', href: null, inForm: false, hasFormAttr: false, box: null };
      }
      const interactive = el.closest('a[href], button, input, select, textarea, summary, label, canvas, iframe, embed, object, video, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], [role="switch"], [role="checkbox"], [role="radio"], [role="combobox"]') || el;
      const tag = interactive.tagName ? interactive.tagName.toLowerCase() : 'unknown';
      const role = interactive.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : '');
      const inputType = tag === 'input' ? String(interactive.type || 'text').toLowerCase() : '';
      const buttonType = tag === 'button' ? String(interactive.getAttribute('type') || '').toLowerCase() : '';
      const aria = interactive.getAttribute('aria-label') || '';
      const labelEl = interactive.id ? document.querySelector('label[for="' + CSS.escape(interactive.id) + '"]') : null;
      const rawLabel = aria || (labelEl ? labelEl.textContent || '' : '') || interactive.innerText || interactive.value || interactive.getAttribute('title') || el.innerText || '';
      const r = interactive.getBoundingClientRect();
      return {
        found: true,
        tag,
        role,
        inputType,
        buttonType,
        label: String(rawLabel).replace(/\\s+/g, ' ').trim().slice(0, 140),
        href: tag === 'a' ? interactive.getAttribute('href') : null,
        inForm: Boolean(interactive.closest('form')),
        hasFormAttr: interactive.hasAttribute('form'),
        box: {
          x: Math.round(r.x),
          y: Math.round(r.y),
          width: Math.round(r.width),
          height: Math.round(r.height),
        },
      };
    })()`)) as RawDomElementInfo;
    return classifyDomElementInfo(info, null);
  } catch {
    return classifyDomElementInfo({
      found: false,
      tag: 'unknown',
      role: 'unknown',
      inputType: '',
      buttonType: '',
      label: '',
      href: null,
      inForm: false,
      hasFormAttr: false,
      box: null,
    });
  }
}
