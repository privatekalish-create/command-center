import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  TAUGHT_WORKFLOW_BLOCK_END,
  TAUGHT_WORKFLOW_BLOCK_START,
  parseTaughtSkillWorkflowBlock,
  serializeTaughtSkillWorkflowBlock,
  type SkillRevisionRecord,
  type TaughtSkillWorkflow,
} from '@command-center/shared';
import { WorkspaceManager } from './workspaceManager.js';

export interface SkillCorrectionSignal {
  detected: boolean;
  triggerType: 'tool_failure' | 'user_correction';
  stepIndex?: number;
  replacementText?: string;
  reason: string;
}

function isWordBoundary(text: string, index: number): boolean {
  if (index <= 0) return true;
  const prev = text.charCodeAt(index - 1);
  const isAlnum = (prev >= 48 && prev <= 57) || (prev >= 65 && prev <= 90) || (prev >= 97 && prev <= 122) || prev === 95;
  return !isAlnum;
}

function skipSeparators(text: string, start: number): number {
  let i = start;
  while (i < text.length && text.charCodeAt(i) <= 32) i += 1;
  if (i < text.length) {
    const ch = text.charCodeAt(i);
    if (ch === 58 || ch === 44 || ch === 45) i += 1; // : , -
  }
  while (i < text.length && text.charCodeAt(i) <= 32) i += 1;
  return i;
}

export function detectSkillCorrectionSignal(
  message: string,
  failedStepIndex?: number,
): SkillCorrectionSignal {
  const text = (message ?? '').trim();
  if (!text) {
    return { detected: false, triggerType: 'tool_failure', reason: 'Empty message' };
  }

  const lower = text.toLowerCase();
  const fixStepIdx = lower.indexOf('fix step ');
  if (fixStepIdx !== -1 && isWordBoundary(lower, fixStepIdx)) {
    let pos = fixStepIdx + 'fix step '.length;
    const digitStart = pos;
    while (pos < text.length && text.charCodeAt(pos) >= 48 && text.charCodeAt(pos) <= 57) pos += 1;
    if (pos > digitStart) {
      const stepNum = Number.parseInt(text.slice(digitStart, pos), 10);
      const replacement = text.slice(skipSeparators(text, pos)).trim();
      if (replacement.length > 0) {
        return {
          detected: true,
          triggerType: 'user_correction',
          stepIndex: Math.max(0, stepNum - 1),
          replacementText: replacement,
          reason: text,
        };
      }
    }
  }

  for (const marker of ['no, instead', 'no instead', 'correction', 'actually']) {
    const idx = lower.indexOf(marker);
    if (idx !== -1 && isWordBoundary(lower, idx)) {
      const replacement = text.slice(skipSeparators(text, idx + marker.length)).trim();
      if (replacement.length > 0) {
        return {
          detected: true,
          triggerType: 'user_correction',
          stepIndex: failedStepIndex,
          replacementText: replacement,
          reason: text,
        };
      }
    }
  }

  if (lower.includes('that step failed') || lower.includes('this step failed')) {
    return {
      detected: true,
      triggerType: 'tool_failure',
      stepIndex: failedStepIndex,
      reason: text,
    };
  }

  const stepFailIdx = lower.indexOf('step ');
  if (stepFailIdx !== -1 && isWordBoundary(lower, stepFailIdx)) {
    let pos = stepFailIdx + 5;
    const digitStart = pos;
    while (pos < text.length && text.charCodeAt(pos) >= 48 && text.charCodeAt(pos) <= 57) pos += 1;
    if (pos > digitStart && lower.startsWith('failed', pos)) {
      const stepNum = Number.parseInt(text.slice(digitStart, pos), 10);
      return {
        detected: true,
        triggerType: 'tool_failure',
        stepIndex: Math.max(0, stepNum - 1),
        reason: text,
      };
    }
  }

  return { detected: false, triggerType: 'tool_failure', reason: 'No correction signal detected' };
}

function rewriteTaughtWorkflowStep(
  workflow: TaughtSkillWorkflow,
  stepIndex: number,
  proposedStepText: string,
): { workflow: TaughtSkillWorkflow; originalStepText: string } | null {
  if (stepIndex < 0 || stepIndex >= workflow.steps.length) return null;
  const target = workflow.steps[stepIndex];
  const originalStepText = JSON.stringify(target);
  let updated = target;

  try {
    const parsedPatch = JSON.parse(proposedStepText) as Record<string, unknown>;
    if (parsedPatch && typeof parsedPatch === 'object') {
      updated = {
        ...target,
        ...parsedPatch,
        id: target.id,
        order: target.order,
      };
    }
  } catch {
    updated = {
      ...target,
      note: proposedStepText.trim(),
    };
  }

  const nextSteps = workflow.steps.map((step, idx) => (idx === stepIndex ? updated : step));
  return {
    workflow: {
      ...workflow,
      steps: nextSteps,
      updatedAt: new Date().toISOString(),
    },
    originalStepText,
  };
}

function rewriteNumberedMarkdownStep(
  markdown: string,
  stepIndex: number,
  proposedStepText: string,
): { content: string; originalStepText: string } | null {
  const targetedNumber = stepIndex + 1;
  const prefix = `${targetedNumber}. `;
  let foundLineStart = -1;
  let cursor = 0;
  while (cursor < markdown.length) {
    const nl = markdown.indexOf('\n', cursor);
    const lineEnd = nl === -1 ? markdown.length : nl;
    const line = markdown.slice(cursor, lineEnd);
    if (line.startsWith(prefix)) {
      // Ensure it's a procedure step (not a subsection) and look for the exact number
      foundLineStart = cursor;
      break;
    }
    if (nl === -1) break;
    cursor = nl + 1;
  }
  if (foundLineStart === -1) return null;
  const lineEndIdx = markdown.indexOf('\n', foundLineStart);
  const end = lineEndIdx === -1 ? markdown.length : lineEndIdx;
  const originalStepText = markdown.slice(foundLineStart, end);
  const replacement = `${targetedNumber}. ${proposedStepText.trim()}`;
  return {
    content: markdown.slice(0, foundLineStart) + replacement + markdown.slice(end),
    originalStepText,
  };
}

export interface ProposeSkillRevisionParams {
  agentWorkspaceDir: string;
  agentId: string;
  skillFilename: string;
  stepIndex: number;
  proposedStepText: string;
  reason: string;
  triggerType: 'tool_failure' | 'user_correction';
}

export function proposeSkillRevision(params: ProposeSkillRevisionParams): {
  revision: SkillRevisionRecord;
  previewContent: string;
} {
  const wm = new WorkspaceManager(path.dirname(params.agentWorkspaceDir));
  const skill = wm.listSkills(params.agentWorkspaceDir).find((s) => s.filename === params.skillFilename);
  if (!skill) {
    throw new Error(`Skill not found: ${params.skillFilename}`);
  }

  const workflow = parseTaughtSkillWorkflowBlock(skill.content);
  let originalStepText = '';
  let proposedStepText = params.proposedStepText.trim();

  if (workflow) {
    const rewritten = rewriteTaughtWorkflowStep(workflow, params.stepIndex, proposedStepText);
    if (!rewritten) {
      throw new Error(`Step index ${params.stepIndex} out of bounds for skill ${params.skillFilename}`);
    }
    originalStepText = rewritten.originalStepText;
  } else {
    const lines = skill.content.split(/\r?\n/);
    const targetPrefix = `${params.stepIndex + 1}. `;
    originalStepText = lines.find((l) => l.startsWith(targetPrefix)) ?? '';
    if (!originalStepText) {
      throw new Error(`Numbered step ${params.stepIndex + 1} not found in ${params.skillFilename}`);
    }
  }

  const revision: SkillRevisionRecord = {
    id: `srev-${crypto.randomUUID().slice(0, 12)}`,
    agentId: params.agentId,
    skillFilename: params.skillFilename,
    skillName: skill.name,
    stepIndex: params.stepIndex,
    originalStepText,
    proposedStepText,
    reason: params.reason,
    triggerType: params.triggerType,
    status: 'pending',
    createdAt: new Date().toISOString(),
  };

  const preview = buildRevisedSkillContent(skill.content, revision);
  return { revision, previewContent: preview };
}

export function buildRevisedSkillContent(
  originalContent: string,
  revision: SkillRevisionRecord,
): string {
  const workflow = parseTaughtSkillWorkflowBlock(originalContent);
  if (workflow) {
    const rewritten = rewriteTaughtWorkflowStep(workflow, revision.stepIndex, revision.proposedStepText);
    if (!rewritten) {
      throw new Error(`Step index ${revision.stepIndex} out of bounds`);
    }
    const startIdx = originalContent.indexOf(TAUGHT_WORKFLOW_BLOCK_START);
    const endIdx = originalContent.indexOf(TAUGHT_WORKFLOW_BLOCK_END, startIdx + TAUGHT_WORKFLOW_BLOCK_START.length);
    if (startIdx === -1 || endIdx === -1) {
      throw new Error('Malformed TaughtSkillWorkflow block markers');
    }
    const tailStart = endIdx + TAUGHT_WORKFLOW_BLOCK_END.length;
    return (
      originalContent.slice(0, startIdx) +
      serializeTaughtSkillWorkflowBlock(rewritten.workflow) +
      originalContent.slice(tailStart)
    );
  }

  const rewrittenMd = rewriteNumberedMarkdownStep(originalContent, revision.stepIndex, revision.proposedStepText);
  if (!rewrittenMd) {
    throw new Error(`Numbered step ${revision.stepIndex + 1} not found`);
  }
  return rewrittenMd.content;
}

export function applySkillRevision(
  agentWorkspaceDir: string,
  skillFilename: string,
  revision: SkillRevisionRecord,
): { applied: boolean; skillFilename: string } {
  const wm = new WorkspaceManager(path.dirname(agentWorkspaceDir));
  const skill = wm.listSkills(agentWorkspaceDir).find((s) => s.filename === skillFilename);
  if (!skill) {
    throw new Error(`Skill not found: ${skillFilename}`);
  }
  const nextContent = buildRevisedSkillContent(skill.content, revision);
  wm.writeSkill(agentWorkspaceDir, skillFilename, nextContent);
  return { applied: true, skillFilename };
}

export function skillFileExists(agentWorkspaceDir: string, skillFilename: string): boolean {
  const skillsDir = path.join(agentWorkspaceDir, 'skills');
  if (!fs.existsSync(skillsDir)) return false;
  const safe = path.basename(skillFilename);
  if (safe !== skillFilename || !safe.endsWith('.md')) return false;
  return fs.existsSync(path.join(skillsDir, safe));
}
