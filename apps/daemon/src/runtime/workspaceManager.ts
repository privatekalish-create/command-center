import fs from 'node:fs';
import path from 'node:path';
import type { SkillFile, WorkspaceFileEntry } from '@command-center/shared';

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

function parseSkillMetadata(filename: string, content: string): { name: string; description: string } {
  const fallbackName = filename.replace(/\.md$/i, '').replace(/[-_]+/g, ' ');
  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fmMatch) {
    const body = fmMatch[1];
    const nameMatch = body.match(/^name:\s*(.+)$/m);
    const descMatch = body.match(/^description:\s*(.+)$/m);
    return {
      name: nameMatch ? nameMatch[1].trim().replace(/^["']|["']$/g, '') : fallbackName,
      description: descMatch ? descMatch[1].trim().replace(/^["']|["']$/g, '') : 'Agent procedure file',
    };
  }
  const headingMatch = content.match(/^#\s+(.+)$/m);
  return {
    name: headingMatch ? headingMatch[1].trim() : fallbackName,
    description: 'Reusable SKILL.md procedure',
  };
}

export class WorkspaceManager {
  constructor(private readonly workspacesRoot: string) {
    fs.mkdirSync(this.workspacesRoot, { recursive: true });
  }

  getWorkspaceDir(slug: string): string {
    if (!/^[a-z0-9-]+$/.test(slug)) {
      throw new SandboxViolationError(`Invalid workspace slug: ${slug}`);
    }
    const candidate = path.resolve(this.workspacesRoot, slug);
    const rootReal = fs.realpathSync(this.workspacesRoot);
    if (!isWithinBase(rootReal, candidate)) {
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
    return fs.existsSync(path.resolve(this.workspacesRoot, slug));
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
    const dir = this.getWorkspaceDir(slug);
    const skillsDir = path.join(dir, 'skills');
    const filesDir = path.join(dir, 'files');
    fs.mkdirSync(skillsDir, { recursive: true });
    fs.mkdirSync(filesDir, { recursive: true });

    const soulPath = path.join(dir, 'SOUL.md');
    if (!fs.existsSync(soulPath)) {
      fs.writeFileSync(soulPath, defaults.soulMd, 'utf-8');
    }

    const agentsPath = path.join(dir, 'AGENTS.md');
    if (!fs.existsSync(agentsPath)) {
      fs.writeFileSync(agentsPath, defaults.agentsMd, 'utf-8');
    }

    const memoryPath = path.join(dir, 'MEMORY.md');
    if (!fs.existsSync(memoryPath)) {
      fs.writeFileSync(memoryPath, defaults.memoryMd, 'utf-8');
    }

    if (defaults.starterSkill) {
      const safeName = this.sanitizeFilename(defaults.starterSkill.filename);
      const skillPath = path.join(skillsDir, safeName);
      if (!fs.existsSync(skillPath)) {
        fs.writeFileSync(skillPath, defaults.starterSkill.content, 'utf-8');
      }
    }

    return dir;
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
        updatedAt: stat.mtime.toISOString(),
      });
    }
    return skills.sort((a, b) => a.filename.localeCompare(b.filename));
  }

  writeSkill(workspaceDir: string, filename: string, content: string): SkillFile {
    const safeName = this.sanitizeFilename(filename);
    const fullPath = this.resolveSafePath(workspaceDir, path.posix.join('skills', safeName));
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content, 'utf-8');
    const stat = fs.statSync(fullPath);
    const meta = parseSkillMetadata(safeName, content);
    return {
      filename: safeName,
      name: meta.name,
      description: meta.description,
      content,
      updatedAt: stat.mtime.toISOString(),
    };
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
    const maxBytes = Math.max(1024, Math.min(262_144, Math.round(opts?.maxBytes ?? 65_536)));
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

    const byteOffset = Math.max(0, Math.min(stat.size, Math.round(opts?.byteOffset ?? 0)));
    const toRead = Math.max(0, Math.min(maxBytes, stat.size - byteOffset));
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
    const stem = path
      .basename(baseName, path.extname(baseName))
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80) || 'attachment';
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
