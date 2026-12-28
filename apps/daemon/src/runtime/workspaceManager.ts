import fs from 'node:fs';
import path from 'node:path';
import type {
  SkillFile,
  SkillProvenance,
  SkillStatus,
  WorkspaceFileEntry,
} from '@command-center/shared';

export class SandboxViolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SandboxViolationError';
  }
}

export interface WorkspaceDefaults {
  soulMd: string;
  agentsMd: string;
  memoryMd: string;
  starterSkill?: {
    filename: string;
    content: string;
  };
}

function isWithinBase(baseReal: string, target: string): boolean {
  const rel = path.relative(baseReal, target);
  if (rel === '') return true;
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false;
  return true;
}

export interface WriteSkillOptions {
  name?: string;
  description?: string;
  provenance?: SkillProvenance;
  status?: SkillStatus;
  triggerSummary?: string;
}

export interface WriteSkillInput extends WriteSkillOptions {
  filename?: string;
  name: string;
  content: string;
}

function sanitizeSkillFilename(filename: string): string {
  if (filename.includes('/') || filename.includes('\\') || filename.includes('..') || filename.includes('\0')) {
    throw new SandboxViolationError(`Invalid filename: ${filename}`);
  }
  const clean = path.basename(filename);
  if (!/^[a-zA-Z0-9._-]+\.md$/i.test(clean)) {
    throw new SandboxViolationError(`Skill filename must be a safe .md name: ${filename}`);
  }
  return clean;
}

function trimChar(input: string, ch: string): string {
  let start = 0;
  let end = input.length;
  while (start < end && input[start] === ch) start += 1;
  while (end > start && input[end - 1] === ch) end -= 1;
  return input.slice(start, end);
}

function deriveSkillFilename(name: string): string {
  const slug = trimChar(
    name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-'),
    '-',
  ).slice(0, 64);
  return `${slug || 'skill'}.md`;
}

function cleanFrontmatterScalar(raw: string): string {
  return raw.replace(/[\r\n]+/g, ' ').trim();
}

function unquoteYamlScalar(raw: string): string {
  return raw.trim().replace(/^["']|["']$/g, '');
}

function extractFrontmatter(content: string): { frontmatter: string; bodyStart: number } | null {
  let start = 0;
  if (content.startsWith('---\r\n')) {
    start = 5;
  } else if (content.startsWith('---\n')) {
    start = 4;
  } else {
    return null;
  }
  let idx = start;
  while (idx < content.length) {
    const nl = content.indexOf('\n', idx);
    if (nl === -1) return null;
    const lineEnd = nl > start && content[nl - 1] === '\r' ? nl - 1 : nl;
    const afterNl = nl + 1;
    if (content.startsWith('---', afterNl)) {
      const frontmatter = content.slice(start, lineEnd);
      let bodyStart = afterNl + 3;
      if (content.startsWith('\r\n', bodyStart)) bodyStart += 2;
      else if (content.startsWith('\n', bodyStart)) bodyStart += 1;
      return { frontmatter, bodyStart };
    }
    idx = afterNl;
  }
  return null;
}

function parseFrontmatterLine(line: string): { key: string; value: string } | null {
  const colonIdx = line.indexOf(':');
  if (colonIdx <= 0) return null;
  const key = line.slice(0, colonIdx);
  if (!/^[a-zA-Z0-9_-]+$/.test(key)) return null;
  return { key, value: line.slice(colonIdx + 1).trim() };
}

function parseSkillMetadata(
  filename: string,
  content: string,
): {
  name: string;
  description: string;
  provenance?: SkillProvenance;
  status: SkillStatus;
  triggerSummary?: string;
} {
  const fallbackName = filename.replace(/\.md$/i, '').replace(/[-_]+/g, ' ');
  const fm = extractFrontmatter(content);
  if (fm) {
    let nameVal: string | undefined;
    let descVal: string | undefined;
    let provVal: string | undefined;
    let statusVal: string | undefined;
    let triggerVal: string | undefined;

    for (const line of fm.frontmatter.split(/\r?\n/)) {
      const parsed = parseFrontmatterLine(line);
      if (!parsed || !parsed.value) continue;
      if (parsed.key === 'name' && nameVal === undefined) {
        nameVal = parsed.value;
      } else if (parsed.key === 'description' && descVal === undefined) {
        descVal = parsed.value;
      } else if (parsed.key === 'provenance' && provVal === undefined) {
        provVal = parsed.value;
      } else if (parsed.key === 'status' && statusVal === undefined) {
        statusVal = parsed.value;
      } else if ((parsed.key === 'trigger' || parsed.key === 'triggerSummary') && triggerVal === undefined) {
        triggerVal = parsed.value;
      }
    }

    const rawProv = provVal ? unquoteYamlScalar(provVal).toLowerCase() : '';
    const provenance: SkillProvenance | undefined =
      rawProv === 'manual' || rawProv === 'taught' || rawProv === 'learned'
        ? rawProv
        : undefined;

    const rawStatus = statusVal ? unquoteYamlScalar(statusVal).toLowerCase() : '';
    const status: SkillStatus = rawStatus === 'proposed' ? 'proposed' : 'active';

    const triggerRaw = triggerVal ? unquoteYamlScalar(triggerVal) : '';

    return {
      name: nameVal ? unquoteYamlScalar(nameVal) : fallbackName,
      description: descVal ? unquoteYamlScalar(descVal) : 'Agent procedure file',
      ...(provenance ? { provenance } : {}),
      status,
      ...(triggerRaw ? { triggerSummary: triggerRaw } : {}),
    };
  }

  let heading: string | null = null;
  for (const line of content.split(/\r?\n/)) {
    if (line.startsWith('#') && line.length > 1 && (line[1] === ' ' || line[1] === '\t')) {
      const text = line.slice(1).trim();
      if (text) {
        heading = text;
        break;
      }
    }
  }
  return {
    name: heading ?? fallbackName,
    description: 'Reusable SKILL.md procedure',
    status: 'active',
  };
}

function serializeSkillContent(
  rawContent: string,
  overrides?: WriteSkillOptions,
): string {
  const hasOverrides = Boolean(
    overrides &&
      (overrides.name !== undefined ||
        overrides.description !== undefined ||
        overrides.provenance !== undefined ||
        overrides.status !== undefined ||
        overrides.triggerSummary !== undefined),
  );
  if (!hasOverrides) return rawContent;

  const fm = extractFrontmatter(rawContent);
  const existingFields = new Map<string, string>();
  const extraLines: string[] = [];
  let body = rawContent;

  if (fm) {
    body = rawContent.slice(fm.bodyStart);
    for (const line of fm.frontmatter.split(/\r?\n/)) {
      const parsed = parseFrontmatterLine(line);
      if (parsed) {
        const normKey = parsed.key === 'triggerSummary' ? 'trigger' : parsed.key;
        if (['name', 'description', 'provenance', 'status', 'trigger'].includes(normKey)) {
          existingFields.set(normKey, unquoteYamlScalar(parsed.value));
        } else {
          extraLines.push(line);
        }
      } else if (line.trim()) {
        extraLines.push(line);
      }
    }
  }

  if (overrides?.name !== undefined) existingFields.set('name', cleanFrontmatterScalar(overrides.name));
  if (overrides?.description !== undefined) {
    existingFields.set('description', cleanFrontmatterScalar(overrides.description));
  }
  if (overrides?.provenance !== undefined) existingFields.set('provenance', overrides.provenance);
  if (overrides?.status !== undefined) existingFields.set('status', overrides.status);
  if (overrides?.triggerSummary !== undefined) {
    const cleanTrigger = cleanFrontmatterScalar(overrides.triggerSummary);
    if (cleanTrigger) existingFields.set('trigger', cleanTrigger);
    else existingFields.delete('trigger');
  }

  const orderedKeys = ['name', 'description', 'provenance', 'status', 'trigger'];
  const fmLines: string[] = [];
  for (const k of orderedKeys) {
    const val = existingFields.get(k);
    if (val !== undefined && val !== '') {
      fmLines.push(`${k}: ${val}`);
    }
  }
  fmLines.push(...extraLines);

  let bodyIdx = 0;
  while (bodyIdx < body.length) {
    if (body[bodyIdx] === '\r' && body[bodyIdx + 1] === '\n') bodyIdx += 2;
    else if (body[bodyIdx] === '\n') bodyIdx += 1;
    else break;
  }
  const trimmedBody = body.slice(bodyIdx);
  return `---\n${fmLines.join('\n')}\n---\n\n${trimmedBody}`;
}

function resolveContainedSkillPath(workspaceDir: string, filename: string): { safeName: string; fullPath: string } {
  const safeName = sanitizeSkillFilename(filename);
  const baseReal = fs.realpathSync(workspaceDir);
  const skillsDir = path.resolve(baseReal, 'skills');
  if (!isWithinBase(baseReal, skillsDir)) {
    throw new SandboxViolationError(`Skills directory escape rejected`);
  }
  const fullPath = path.resolve(skillsDir, safeName);
  if (!isWithinBase(baseReal, fullPath)) {
    throw new SandboxViolationError(`Path traversal outside skills/ rejected: ${filename}`);
  }
  if (fs.existsSync(fullPath)) {
    const realTarget = fs.realpathSync(fullPath);
    if (!isWithinBase(baseReal, realTarget)) {
      throw new SandboxViolationError(`Symlink escape outside skills/ rejected: ${filename}`);
    }
    return { safeName, fullPath: realTarget };
  }
  return { safeName, fullPath };
}

export function writeSkill(
  workspaceDir: string,
  filenameOrInput: string | WriteSkillInput,
  contentArg?: string,
  optsArg?: WriteSkillOptions,
): SkillFile {
  const isObjectInput = typeof filenameOrInput === 'object' && filenameOrInput !== null;
  const rawFilename = isObjectInput
    ? filenameOrInput.filename?.trim() || deriveSkillFilename(filenameOrInput.name)
    : filenameOrInput;
  const rawContent = isObjectInput ? filenameOrInput.content : String(contentArg ?? '');
  const opts: WriteSkillOptions | undefined = isObjectInput
    ? {
        name: filenameOrInput.name,
        description: filenameOrInput.description,
        provenance: filenameOrInput.provenance,
        status: filenameOrInput.status,
        triggerSummary: filenameOrInput.triggerSummary,
      }
    : optsArg;

  const { safeName, fullPath } = resolveContainedSkillPath(workspaceDir, rawFilename);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  const finalContent = serializeSkillContent(rawContent, opts);
  fs.writeFileSync(fullPath, finalContent, 'utf-8');
  const stat = fs.statSync(fullPath);
  const meta = parseSkillMetadata(safeName, finalContent);
  return {
    filename: safeName,
    name: meta.name,
    description: meta.description,
    content: finalContent,
    ...(meta.provenance ? { provenance: meta.provenance } : {}),
    status: meta.status,
    ...(meta.triggerSummary ? { triggerSummary: meta.triggerSummary } : {}),
    updatedAt: stat.mtime.toISOString(),
  };
}

export function confirmSkill(workspaceDir: string, filename: string): SkillFile | null {
  const { safeName, fullPath } = resolveContainedSkillPath(workspaceDir, filename);
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    return null;
  }
  const existingContent = fs.readFileSync(fullPath, 'utf-8');
  const meta = parseSkillMetadata(safeName, existingContent);
  const updatedContent = serializeSkillContent(existingContent, {
    name: meta.name,
    description: meta.description,
    ...(meta.provenance ? { provenance: meta.provenance } : {}),
    status: 'active',
    ...(meta.triggerSummary ? { triggerSummary: meta.triggerSummary } : {}),
  });
  fs.writeFileSync(fullPath, updatedContent, 'utf-8');
  const stat = fs.statSync(fullPath);
  const nextMeta = parseSkillMetadata(safeName, updatedContent);
  return {
    filename: safeName,
    name: nextMeta.name,
    description: nextMeta.description,
    content: updatedContent,
    ...(nextMeta.provenance ? { provenance: nextMeta.provenance } : {}),
    status: nextMeta.status,
    ...(nextMeta.triggerSummary ? { triggerSummary: nextMeta.triggerSummary } : {}),
    updatedAt: stat.mtime.toISOString(),
  };
}

export function deleteSkill(workspaceDir: string, filename: string): boolean {
  const { fullPath } = resolveContainedSkillPath(workspaceDir, filename);
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    return false;
  }
  fs.unlinkSync(fullPath);
  return true;
}

export class WorkspaceManager {
  constructor(private readonly workspacesRoot: string) {
    fs.mkdirSync(this.workspacesRoot, { recursive: true });
  }

  getWorkspaceDir(slug: string): string {
    if (!/^[a-z0-9-]+$/.test(slug)) {
      throw new SandboxViolationError(`Invalid workspace slug: ${slug}`);
    }
    const rootReal = fs.realpathSync(this.workspacesRoot);
    const candidate = path.resolve(rootReal, slug);
    if (!candidate.startsWith(rootReal + path.sep) || !isWithinBase(rootReal, candidate)) {
      throw new SandboxViolationError(`Workspace escape rejected: ${slug}`);
    }
    return candidate;
  }

  resolveSafePath(workspaceDir: string, relativePath: string): string {
    if (relativePath.includes('\0')) {
      throw new SandboxViolationError('Null byte rejected in path');
    }
    const normalizedRel = relativePath.replace(/\\/g, '/');
    if (path.isAbsolute(relativePath) || normalizedRel.startsWith('/')) {
      throw new SandboxViolationError(`Absolute path rejected: ${relativePath}`);
    }
    if (/^[a-zA-Z]:/.test(normalizedRel)) {
      throw new SandboxViolationError(`Drive-qualified path rejected: ${relativePath}`);
    }

    const baseReal = fs.realpathSync(workspaceDir);
    const resolved = path.resolve(baseReal, normalizedRel);
    if (!isWithinBase(baseReal, resolved)) {
      throw new SandboxViolationError(`Path traversal outside workspace rejected: ${relativePath}`);
    }

    // If the target exists, resolve symlinks and re-check boundary.
    if (fs.existsSync(resolved)) {
      const targetReal = fs.realpathSync(resolved);
      if (!isWithinBase(baseReal, targetReal)) {
        throw new SandboxViolationError(`Symlink escape outside workspace rejected: ${relativePath}`);
      }
      return targetReal;
    }

    // Otherwise check the nearest existing ancestor directory for symlink escape.
    let ancestor = path.dirname(resolved);
    while (!fs.existsSync(ancestor)) {
      const parent = path.dirname(ancestor);
      if (parent === ancestor) break;
      ancestor = parent;
    }
    if (fs.existsSync(ancestor)) {
      const ancestorReal = fs.realpathSync(ancestor);
      if (!isWithinBase(baseReal, ancestorReal)) {
        throw new SandboxViolationError(`Ancestor symlink escape rejected: ${relativePath}`);
      }
    }

    return resolved;
  }

  hasWorkspaceDir(slug: string): boolean {
    if (!/^[a-z0-9-]+$/.test(slug)) return false;
    const rootReal = fs.realpathSync(this.workspacesRoot);
    const candidate = path.resolve(rootReal, slug);
    if (!candidate.startsWith(rootReal + path.sep)) return false;
    return fs.existsSync(candidate);
  }

  deleteAgentWorkspace(workspaceDir: string): boolean {
    if (!workspaceDir) return false;
    const rootReal = fs.realpathSync(this.workspacesRoot);
    const resolved = path.resolve(workspaceDir);
    if (!isWithinBase(rootReal, resolved) || resolved === rootReal) {
      throw new SandboxViolationError(`Refusing to delete path outside workspaces root: ${workspaceDir}`);
    }
    if (!fs.existsSync(resolved)) return false;
    fs.rmSync(resolved, { recursive: true, force: true });
    return true;
  }

  ensureAgentWorkspace(slug: string, defaults: WorkspaceDefaults): string {
    const rootReal = fs.realpathSync(this.workspacesRoot);
    const dir = this.getWorkspaceDir(slug);
    const resolvedDir = path.resolve(dir);
    if (!resolvedDir.startsWith(rootReal + path.sep)) {
      throw new SandboxViolationError(`Workspace escape rejected: ${slug}`);
    }

    const skillsDir = path.resolve(resolvedDir, 'skills');
    if (!skillsDir.startsWith(rootReal + path.sep) || !skillsDir.startsWith(resolvedDir + path.sep)) {
      throw new SandboxViolationError('Skills directory escape rejected');
    }
    const filesDir = path.resolve(resolvedDir, 'files');
    if (!filesDir.startsWith(rootReal + path.sep) || !filesDir.startsWith(resolvedDir + path.sep)) {
      throw new SandboxViolationError('Files directory escape rejected');
    }
    fs.mkdirSync(skillsDir, { recursive: true });
    fs.mkdirSync(filesDir, { recursive: true });

    const soulPath = path.resolve(resolvedDir, 'SOUL.md');
    if (!soulPath.startsWith(rootReal + path.sep) || !soulPath.startsWith(resolvedDir + path.sep)) {
      throw new SandboxViolationError('SOUL.md path escape rejected');
    }
    if (!fs.existsSync(soulPath)) {
      fs.writeFileSync(soulPath, defaults.soulMd, 'utf-8');
    }

    const agentsPath = path.resolve(resolvedDir, 'AGENTS.md');
    if (!agentsPath.startsWith(rootReal + path.sep) || !agentsPath.startsWith(resolvedDir + path.sep)) {
      throw new SandboxViolationError('AGENTS.md path escape rejected');
    }
    if (!fs.existsSync(agentsPath)) {
      fs.writeFileSync(agentsPath, defaults.agentsMd, 'utf-8');
    }

    const memoryPath = path.resolve(resolvedDir, 'MEMORY.md');
    if (!memoryPath.startsWith(rootReal + path.sep) || !memoryPath.startsWith(resolvedDir + path.sep)) {
      throw new SandboxViolationError('MEMORY.md path escape rejected');
    }
    if (!fs.existsSync(memoryPath)) {
      fs.writeFileSync(memoryPath, defaults.memoryMd, 'utf-8');
    }

    if (defaults.starterSkill) {
      const safeName = this.sanitizeFilename(defaults.starterSkill.filename);
      const skillPath = path.resolve(skillsDir, safeName);
      if (!skillPath.startsWith(rootReal + path.sep) || !skillPath.startsWith(skillsDir + path.sep)) {
        throw new SandboxViolationError(`Starter skill path escape rejected: ${safeName}`);
      }
      if (!fs.existsSync(skillPath)) {
        fs.writeFileSync(skillPath, defaults.starterSkill.content, 'utf-8');
      }
    }

    return resolvedDir;
  }

  private sanitizeFilename(filename: string): string {
    if (filename.includes('/') || filename.includes('\\') || filename.includes('..') || filename.includes('\0')) {
      throw new SandboxViolationError(`Invalid filename: ${filename}`);
    }
    const clean = path.basename(filename);
    if (!/^[a-zA-Z0-9._-]+\.md$/i.test(clean)) {
      throw new SandboxViolationError(`Skill filename must be a safe .md name: ${filename}`);
    }
    return clean;
  }

  private readDoc(workspaceDir: string, filename: 'SOUL.md' | 'AGENTS.md' | 'MEMORY.md'): string {
    const filePath = this.resolveSafePath(workspaceDir, filename);
    if (!fs.existsSync(filePath)) return '';
    return fs.readFileSync(filePath, 'utf-8');
  }

  private writeDoc(workspaceDir: string, filename: 'SOUL.md' | 'AGENTS.md' | 'MEMORY.md', content: string): void {
    const filePath = this.resolveSafePath(workspaceDir, filename);
    fs.writeFileSync(filePath, content, 'utf-8');
  }

  readSoul(workspaceDir: string): string {
    return this.readDoc(workspaceDir, 'SOUL.md');
  }

  writeSoul(workspaceDir: string, content: string): void {
    this.writeDoc(workspaceDir, 'SOUL.md', content);
  }

  readAgentsMd(workspaceDir: string): string {
    return this.readDoc(workspaceDir, 'AGENTS.md');
  }

  writeAgentsMd(workspaceDir: string, content: string): void {
    this.writeDoc(workspaceDir, 'AGENTS.md', content);
  }

  readMemoryMd(workspaceDir: string): string {
    return this.readDoc(workspaceDir, 'MEMORY.md');
  }

  writeMemoryMd(workspaceDir: string, content: string): void {
    this.writeDoc(workspaceDir, 'MEMORY.md', content);
  }

  listSkills(workspaceDir: string): SkillFile[] {
    const skillsDir = this.resolveSafePath(workspaceDir, 'skills');
    if (!fs.existsSync(skillsDir)) return [];
    const entries = fs.readdirSync(skillsDir, { withFileTypes: true });
    const skills: SkillFile[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
      const fullPath = this.resolveSafePath(workspaceDir, path.posix.join('skills', entry.name));
      const content = fs.readFileSync(fullPath, 'utf-8');
      const stat = fs.statSync(fullPath);
      const meta = parseSkillMetadata(entry.name, content);
      skills.push({
        filename: entry.name,
        name: meta.name,
        description: meta.description,
        content,
        ...(meta.provenance ? { provenance: meta.provenance } : {}),
        status: meta.status,
        ...(meta.triggerSummary ? { triggerSummary: meta.triggerSummary } : {}),
        updatedAt: stat.mtime.toISOString(),
      });
    }
    return skills.sort((a, b) => a.filename.localeCompare(b.filename));
  }

  writeSkill(
    workspaceDir: string,
    filename: string,
    content: string,
    opts?: WriteSkillOptions,
  ): SkillFile;
  writeSkill(workspaceDir: string, input: WriteSkillInput): SkillFile;
  writeSkill(
    workspaceDir: string,
    filenameOrInput: string | WriteSkillInput,
    contentArg?: string,
    optsArg?: WriteSkillOptions,
  ): SkillFile {
    const isObjectInput = typeof filenameOrInput === 'object' && filenameOrInput !== null;
    const rawFilename = isObjectInput
      ? filenameOrInput.filename?.trim() || deriveSkillFilename(filenameOrInput.name)
      : filenameOrInput;
    const safeName = this.sanitizeFilename(rawFilename);
    this.resolveSafePath(workspaceDir, path.posix.join('skills', safeName));
    if (isObjectInput) {
      return writeSkill(workspaceDir, { ...filenameOrInput, filename: safeName });
    }
    return writeSkill(workspaceDir, safeName, String(contentArg ?? ''), optsArg);
  }

  confirmSkill(workspaceDir: string, filename: string): SkillFile | null {
    const safeName = this.sanitizeFilename(filename);
    this.resolveSafePath(workspaceDir, path.posix.join('skills', safeName));
    return confirmSkill(workspaceDir, safeName);
  }

  deleteSkill(workspaceDir: string, filename: string): boolean {
    const safeName = this.sanitizeFilename(filename);
    this.resolveSafePath(workspaceDir, path.posix.join('skills', safeName));
    return deleteSkill(workspaceDir, safeName);
  }

  resolveFilesPath(
    workspaceDir: string,
    rawRelativePath: string,
    opts?: { allowRoot?: boolean },
  ): { fullPath: string; filesRoot: string; normalizedPath: string } {
    if (typeof rawRelativePath !== 'string' || rawRelativePath.includes('\0')) {
      throw new SandboxViolationError('Null byte rejected in path');
    }
    const rawTrim = rawRelativePath.trim();
    if (
      rawTrim.startsWith('/') ||
      rawTrim.startsWith('\\') ||
      /^[a-zA-Z]:/.test(rawTrim) ||
      path.isAbsolute(rawTrim)
    ) {
      throw new SandboxViolationError(`Absolute or drive-qualified path rejected: ${rawRelativePath}`);
    }
    const normalized = rawTrim.replace(/\\/g, '/').replace(/\/+/g, '/');
    const segments = normalized.split('/').filter((s) => s.length > 0);
    if (segments.some((seg) => seg === '..' || seg === '.')) {
      throw new SandboxViolationError(`Path traversal outside files/ rejected: ${rawRelativePath}`);
    }
    const filesDir = path.join(workspaceDir, 'files');
    fs.mkdirSync(filesDir, { recursive: true });
    const filesReal = fs.realpathSync(filesDir);
    const normalizedPath = segments.join('/');
    if (!normalizedPath) {
      if (opts?.allowRoot) {
        return { fullPath: filesReal, filesRoot: filesReal, normalizedPath: '' };
      }
      throw new SandboxViolationError('Cannot target the files/ root directory');
    }
    const resolved = path.resolve(filesReal, normalizedPath);
    if (!isWithinBase(filesReal, resolved)) {
      throw new SandboxViolationError(`Path traversal outside files/ rejected: ${rawRelativePath}`);
    }
    if (!opts?.allowRoot && resolved === filesReal) {
      throw new SandboxViolationError('Cannot target the files/ root directory');
    }
    if (fs.existsSync(resolved)) {
      const targetReal = fs.realpathSync(resolved);
      if (!isWithinBase(filesReal, targetReal)) {
        throw new SandboxViolationError(`Symlink escape outside files/ rejected: ${rawRelativePath}`);
      }
      if (!opts?.allowRoot && targetReal === filesReal) {
        throw new SandboxViolationError('Cannot target the files/ root directory');
      }
      return { fullPath: targetReal, filesRoot: filesReal, normalizedPath };
    }
    let ancestor = path.dirname(resolved);
    while (!fs.existsSync(ancestor)) {
      const parent = path.dirname(ancestor);
      if (parent === ancestor) break;
      ancestor = parent;
    }
    if (fs.existsSync(ancestor)) {
      const ancestorReal = fs.realpathSync(ancestor);
      if (!isWithinBase(filesReal, ancestorReal)) {
        throw new SandboxViolationError(`Ancestor symlink escape outside files/ rejected: ${rawRelativePath}`);
      }
    }
    return { fullPath: resolved, filesRoot: filesReal, normalizedPath };
  }

  listFilesDetailed(
    workspaceDir: string,
    opts?: { maxDepth?: number; maxEntries?: number },
  ): {
    files: WorkspaceFileEntry[];
    truncated: boolean;
    truncatedByDepth: boolean;
    truncatedByLimit: boolean;
    maxDepth: number;
    maxEntries: number;
  } {
    const maxDepth = opts?.maxDepth ?? 3;
    const maxEntries = opts?.maxEntries ?? 200;
    const filesDir = this.resolveSafePath(workspaceDir, 'files');
    if (!fs.existsSync(filesDir)) {
      return { files: [], truncated: false, truncatedByDepth: false, truncatedByLimit: false, maxDepth, maxEntries };
    }
    const results: WorkspaceFileEntry[] = [];
    let truncatedByDepth = false;
    let truncatedByLimit = false;

    const walk = (dir: string, relPrefix: string, depth: number): void => {
      if (depth > maxDepth) {
        truncatedByDepth = true;
        return;
      }
      if (results.length >= maxEntries) {
        truncatedByLimit = true;
        return;
      }
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        if (results.length >= maxEntries) {
          truncatedByLimit = true;
          return;
        }
        const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        let stat: fs.Stats;
        try {
          const safe = this.resolveFilesPath(workspaceDir, relPath).fullPath;
          stat = fs.statSync(safe);
        } catch {
          continue;
        }
        results.push({
          path: relPath,
          name: entry.name,
          size: stat.size,
          isDirectory: entry.isDirectory(),
          updatedAt: stat.mtime.toISOString(),
        });
        if (entry.isDirectory()) {
          walk(full, relPath, depth + 1);
        }
      }
    };

    walk(filesDir, '', 0);
    return {
      files: results.sort((a, b) => a.path.localeCompare(b.path)),
      truncated: truncatedByDepth || truncatedByLimit,
      truncatedByDepth,
      truncatedByLimit,
      maxDepth,
      maxEntries,
    };
  }

  listFiles(workspaceDir: string): WorkspaceFileEntry[] {
    return this.listFilesDetailed(workspaceDir).files;
  }

  readWorkspaceFile(workspaceDir: string, rawRelativePath: string): { path: string; content: string; size: number } {
    const { fullPath: targetPath, normalizedPath: normalized } = this.resolveFilesPath(workspaceDir, rawRelativePath);
    if (!fs.existsSync(targetPath)) {
      const err = new Error(`File not found: ${normalized}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    const stat = fs.statSync(targetPath);
    if (stat.isDirectory()) {
      const err = new Error(`Path is a directory: ${normalized}`) as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }
    if (stat.size > 512 * 1024) {
      const err = new Error(`File exceeds 512 KB preview limit`) as Error & { statusCode?: number };
      err.statusCode = 413;
      throw err;
    }
    return {
      path: normalized,
      content: fs.readFileSync(targetPath, 'utf-8'),
      size: stat.size,
    };
  }

  readWorkspaceFileRange(
    workspaceDir: string,
    rawRelativePath: string,
    opts?: { startLine?: number; endLine?: number; byteOffset?: number; maxBytes?: number },
  ): {
    path: string;
    content: string;
    totalBytes: number;
    totalLines: number | null;
    startLine: number | null;
    endLine: number | null;
    byteOffset: number;
    bytesRead: number;
    truncated: boolean;
    nextByteOffset: number | null;
  } {
    const { fullPath: targetPath, normalizedPath: normalized } = this.resolveFilesPath(workspaceDir, rawRelativePath);
    if (!fs.existsSync(targetPath)) {
      const err = new Error(`File not found: ${normalized}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    const stat = fs.statSync(targetPath);
    if (stat.isDirectory()) {
      const err = new Error(`Path is a directory: ${normalized}`) as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }
    const MAX_FILE_BYTES = 50 * 1024 * 1024;
    if (stat.size > MAX_FILE_BYTES) {
      const err = new Error(`File exceeds 50 MB ranged read limit (${stat.size} bytes)`) as Error & { statusCode?: number };
      err.statusCode = 413;
      throw err;
    }
    const MAX_RANGE_READ_BYTES = 262_144;
    const rawMaxBytes = Number(opts?.maxBytes);
    const maxBytes = Number.isFinite(rawMaxBytes)
      ? Math.min(Math.max(1024, Math.round(rawMaxBytes)), MAX_RANGE_READ_BYTES)
      : 65_536;
    const useLineMode = opts?.startLine !== undefined || opts?.endLine !== undefined;

    if (useLineMode && opts?.byteOffset === undefined) {
      const startLine = Math.max(1, Math.round(opts?.startLine ?? 1));
      const endLineReq = opts?.endLine !== undefined ? Math.max(startLine, Math.round(opts.endLine)) : startLine + 499;
      // Stream/read chunks safely to avoid allocating giant slices on huge files
      const rawBuf = fs.readFileSync(targetPath);
      const text = rawBuf.toString('utf-8');
      const lines = text.split(/\r?\n/);
      const totalLines = lines.length;
      const clampedEnd = Math.min(totalLines, endLineReq);
      const selected = lines.slice(startLine - 1, clampedEnd);
      let joined = selected.join('\n');
      let truncated = clampedEnd < totalLines;
      let actualEnd = clampedEnd;
      if (Buffer.byteLength(joined, 'utf-8') > maxBytes) {
        joined = Buffer.from(joined, 'utf-8').subarray(0, maxBytes).toString('utf-8');
        const consumedNewlines = joined.split('\n').length;
        actualEnd = Math.min(clampedEnd, startLine + consumedNewlines - 1);
        truncated = true;
      }
      return {
        path: normalized,
        content: joined,
        totalBytes: stat.size,
        totalLines,
        startLine,
        endLine: actualEnd,
        byteOffset: 0,
        bytesRead: Buffer.byteLength(joined, 'utf-8'),
        truncated,
        nextByteOffset: null,
      };
    }

    const rawByteOffset = Number(opts?.byteOffset);
    const byteOffset = Number.isFinite(rawByteOffset)
      ? Math.max(0, Math.min(stat.size, Math.round(rawByteOffset)))
      : 0;
    const remainingBytes = Math.max(0, stat.size - byteOffset);
    const toRead = Math.min(
      Math.max(0, Math.trunc(Math.min(maxBytes, remainingBytes))),
      MAX_RANGE_READ_BYTES,
    );
    if (!Number.isFinite(toRead) || toRead < 0 || toRead > MAX_RANGE_READ_BYTES) {
      throw new RangeError(`Ranged read size out of bounds: ${toRead}`);
    }
    const buf = Buffer.alloc(toRead);
    let bytesRead = 0;
    if (toRead > 0) {
      const fd = fs.openSync(targetPath, 'r');
      try {
        bytesRead = fs.readSync(fd, buf, 0, toRead, byteOffset);
      } finally {
        fs.closeSync(fd);
      }
    }
    const content = buf.subarray(0, bytesRead).toString('utf-8');
    const nextPos = byteOffset + bytesRead;
    const truncated = nextPos < stat.size;
    return {
      path: normalized,
      content,
      totalBytes: stat.size,
      totalLines: stat.size <= 2 * 1024 * 1024 ? content.split(/\r?\n/).length : null,
      startLine: null,
      endLine: null,
      byteOffset,
      bytesRead,
      truncated,
      nextByteOffset: truncated ? nextPos : null,
    };
  }

  editWorkspaceFile(
    workspaceDir: string,
    rawRelativePath: string,
    edits: Array<{ target: string; replacement: string; replaceAll?: boolean }>,
  ): { path: string; replacements: number; bytes: number } {
    if (!Array.isArray(edits) || edits.length === 0) {
      throw new Error('edits must be a non-empty array of { target, replacement, replaceAll? }');
    }
    const { fullPath: targetPath, normalizedPath: normalized } = this.resolveFilesPath(workspaceDir, rawRelativePath);
    if (!fs.existsSync(targetPath)) {
      const err = new Error(`File not found: ${normalized}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    const stat = fs.statSync(targetPath);
    if (stat.isDirectory()) {
      const err = new Error(`Path is a directory: ${normalized}`) as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }
    if (stat.size > 10 * 1024 * 1024) {
      const err = new Error('File exceeds 10 MB atomic edit limit') as Error & { statusCode?: number };
      err.statusCode = 413;
      throw err;
    }
    const original = fs.readFileSync(targetPath, 'utf-8');
    let working = original;
    let totalReplacements = 0;

    // Validate all edits atomically against the original text before mutating anything on disk
    for (let i = 0; i < edits.length; i += 1) {
      const edit = edits[i];
      if (typeof edit.target !== 'string' || edit.target.length === 0) {
        throw new Error(`Edit #${i + 1}: target must be a non-empty string`);
      }
      if (typeof edit.replacement !== 'string') {
        throw new Error(`Edit #${i + 1}: replacement must be a string`);
      }
      const firstIdx = original.indexOf(edit.target);
      if (firstIdx < 0) {
        throw new Error(`Edit #${i + 1}: target text not found in "${normalized}"`);
      }
      if (!edit.replaceAll) {
        const secondIdx = original.indexOf(edit.target, firstIdx + edit.target.length);
        if (secondIdx >= 0) {
          throw new Error(
            `Edit #${i + 1}: target text appears multiple times in "${normalized}". Include more surrounding context or set replaceAll=true.`,
          );
        }
      }
    }

    for (const edit of edits) {
      if (edit.replaceAll) {
        const parts = working.split(edit.target);
        totalReplacements += parts.length - 1;
        working = parts.join(edit.replacement);
      } else {
        const idx = working.indexOf(edit.target);
        if (idx < 0) {
          throw new Error(`Overlapping edits prevented applying target in "${normalized}"`);
        }
        working = working.slice(0, idx) + edit.replacement + working.slice(idx + edit.target.length);
        totalReplacements += 1;
      }
    }

    fs.writeFileSync(targetPath, working, 'utf-8');
    return {
      path: normalized,
      replacements: totalReplacements,
      bytes: Buffer.byteLength(working, 'utf-8'),
    };
  }

  moveWorkspaceFile(
    workspaceDir: string,
    fromRelPath: string,
    toRelPath: string,
    overwrite = false,
  ): { from: string; to: string; overwritten: boolean } {
    const src = this.resolveFilesPath(workspaceDir, fromRelPath);
    const dst = this.resolveFilesPath(workspaceDir, toRelPath);
    if (!fs.existsSync(src.fullPath)) {
      const err = new Error(`Source file not found: ${src.normalizedPath}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    const srcStat = fs.statSync(src.fullPath);
    if (srcStat.isDirectory()) {
      throw new SandboxViolationError(`Refusing to move directory via workspace_move_file: ${src.normalizedPath}`);
    }
    let overwritten = false;
    if (fs.existsSync(dst.fullPath)) {
      const dstStat = fs.statSync(dst.fullPath);
      if (dstStat.isDirectory()) {
        throw new SandboxViolationError(`Destination is a directory: ${dst.normalizedPath}`);
      }
      if (!overwrite) {
        const err = new Error(`Destination already exists: ${dst.normalizedPath}. Pass overwrite=true to replace it.`) as Error & { statusCode?: number };
        err.statusCode = 409;
        throw err;
      }
      overwritten = true;
    }
    fs.mkdirSync(path.dirname(dst.fullPath), { recursive: true });
    const verifiedDst = this.resolveFilesPath(workspaceDir, dst.normalizedPath);
    if (overwritten && src.fullPath !== verifiedDst.fullPath) {
      fs.unlinkSync(verifiedDst.fullPath);
    }
    try {
      fs.renameSync(src.fullPath, verifiedDst.fullPath);
    } catch (err) {
      const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
      if (code === 'EXDEV') {
        fs.copyFileSync(src.fullPath, verifiedDst.fullPath);
        fs.unlinkSync(src.fullPath);
      } else {
        throw err;
      }
    }
    return {
      from: src.normalizedPath,
      to: verifiedDst.normalizedPath,
      overwritten,
    };
  }

  writeWorkspaceFile(workspaceDir: string, rawRelativePath: string, content: string): { path: string; bytes: number } {
    const { fullPath: targetPath, normalizedPath: normalized } = this.resolveFilesPath(workspaceDir, rawRelativePath);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    // Re-check symlink containment after creating parent directories
    const { fullPath: verified } = this.resolveFilesPath(workspaceDir, normalized);
    fs.writeFileSync(verified, content, 'utf-8');
    return {
      path: normalized,
      bytes: Buffer.byteLength(content, 'utf-8'),
    };
  }

  deleteWorkspaceFile(workspaceDir: string, rawRelativePath: string): { path: string; deleted: boolean } {
    const { fullPath: targetPath, normalizedPath: normalized } = this.resolveFilesPath(workspaceDir, rawRelativePath);
    if (!fs.existsSync(targetPath)) {
      return { path: normalized, deleted: false };
    }
    const stat = fs.statSync(targetPath);
    if (stat.isDirectory()) {
      throw new SandboxViolationError(`Refusing to recursively delete directory via file tool: ${normalized}`);
    }
    fs.unlinkSync(targetPath);
    return { path: normalized, deleted: true };
  }

  saveAttachmentFile(
    workspaceDir: string,
    attachmentId: string,
    rawFilename: string,
    bytes: Buffer,
  ): { storedName: string; workspaceRelPath: string; fullPath: string; sizeBytes: number } {
    const baseName = path.basename(rawFilename.replace(/\\/g, '/')).replace(/\0/g, '').trim() || 'file';
    const ext = path.extname(baseName).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 16);
    const stem =
      trimChar(
        path
          .basename(baseName, path.extname(baseName))
          .replace(/[^a-zA-Z0-9._-]+/g, '_'),
        '_',
      ).slice(0, 80) || 'attachment';
    const safeId = attachmentId.replace(/[^a-zA-Z0-9_-]/g, '');
    const storedName = `${safeId}-${stem}${ext}`;
    const workspaceRelPath = `attachments/${storedName}`;
    const targetPath = this.resolveSafePath(workspaceDir, `files/${workspaceRelPath}`);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const verified = this.resolveSafePath(workspaceDir, `files/${workspaceRelPath}`);
    fs.writeFileSync(verified, bytes);
    return {
      storedName,
      workspaceRelPath,
      fullPath: verified,
      sizeBytes: bytes.length,
    };
  }

  resolveAttachmentPath(workspaceDir: string, workspaceRelPath: string): string {
    const normalized = workspaceRelPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized.startsWith('attachments/') || normalized.includes('..') || normalized.includes('\0')) {
      throw new SandboxViolationError(`Invalid attachment path: ${workspaceRelPath}`);
    }
    return this.resolveSafePath(workspaceDir, `files/${normalized}`);
  }

  deleteAttachmentFile(workspaceDir: string, workspaceRelPath: string): boolean {
    try {
      const target = this.resolveAttachmentPath(workspaceDir, workspaceRelPath);
      if (fs.existsSync(target) && fs.statSync(target).isFile()) {
        fs.unlinkSync(target);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }
}

const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.yaml', '.yml', '.xml',
  '.html', '.htm', '.css', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.py', '.rb', '.go', '.rs', '.java', '.c', '.h', '.cpp', '.hpp', '.cs',
  '.sh', '.ps1', '.bat', '.sql', '.ini', '.toml', '.env', '.log', '.svg',
]);

export function extractSafeTextPreview(bytes: Buffer, filename: string, mimeType: string): string | null {
  const lowerMime = mimeType.toLowerCase();
  const ext = path.extname(filename).toLowerCase();
  const isText =
    lowerMime.startsWith('text/') ||
    lowerMime === 'application/json' ||
    lowerMime === 'application/xml' ||
    lowerMime === 'application/javascript' ||
    TEXT_EXTENSIONS.has(ext);
  if (!isText) return null;
  if (bytes.subarray(0, 1024).includes(0)) return null;
  const decoded = bytes.subarray(0, 16_384).toString('utf-8');
  return decoded.slice(0, 4000);
}
