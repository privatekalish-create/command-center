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

export function detectSkillCorrectionSignal(
  message: string,
  failedStepIndex?: number,
): SkillCorrectionSignal {
  const text = (message ?? '').trim();
  if (!text) {
    return { detected: false, triggerType: 'tool_failure', reason: 'Empty message' };
  }

  const fixStepMatch = /\bfix\s+step\s+(\d+)\s*[:,-]?\s*(.+)$/i.exec(text);
  if (fixStepMatch) {
    const stepNum = Number.parseInt(fixStepMatch[1], 10);
    return {
      detected: true,
      triggerType: 'user_correction',
      stepIndex: Math.max(0, stepNum - 1),
      replacementText: fixStepMatch[2].trim(),
      reason: text,
    };
  }

  const correctionMatch = /\b(?:correction|actually|no,?\s+instead)\s*[:,-]?\s*(.+)$/i.exec(text);
  if (correctionMatch && correctionMatch[1].trim().length > 0) {
    return {
      detected: true,
      triggerType: 'user_correction',
      stepIndex: failedStepIndex,
      replacementText: correctionMatch[1].trim(),
      reason: text,
    };
  }

  if (/\b(?:that step failed|step\s+\d+\s+failed|this step failed)\b/i.test(text)) {
    const stepMention = /\bstep\s+(\d+)\s+failed\b/i.exec(text);
    const parsedIdx = stepMention ? Math.max(0, Number.parseInt(stepMention[1], 10) - 1) : undefined;
    return {
      detected: true,
      triggerType: 'tool_failure',
      stepIndex: parsedIdx ?? failedStepIndex,
      reason: text,
    };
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
