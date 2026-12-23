import { humanLabelRuleLimits, prepareHumanLabelRules, type HumanLabelRule } from './documentLabelRules';
import { z } from 'zod';
import { checkLimits, parseChecks, stepStatuses, type DryRun, type RecipeChecks } from './recipeChecks';
import { proposalRecordsSchema, type ProposalRecord } from './stepProposals';

/**
 * Version 0 of a reusable inspection recipe (Issue #44): the instruction and the
 * label rules a person wrote, saved as a file so the same check can run on the
 * next document. It holds nothing about the document itself. Version 1 adds
 * deterministic check steps; a recipe without steps is still written as version 0.
 */
export const RECIPE_KIND = 'astra-inspection-recipe';
export const RECIPE_VERSION = 0;
export const CHECK_RECIPE_VERSION = 1;
export const recipeLimits = { instruction: 4000, name: 120, bytes: 200_000 } as const;

const exampleSchema = z.object({
  /** Identifies the document the results came from. */
  sourceHash: z.string().regex(/^[\da-f]{64}$/iu).optional(),
  missingRequirements: z.array(z.string().max(checkLimits.text)).max(checkLimits.requires),
  results: z.array(z.object({ step: z.string().max(100), status: z.enum(stepStatuses), text: z.string().max(checkLimits.text).optional(), pageNumber: z.number().int().min(1).optional() }).strict()).max(checkLimits.steps),
  proposals: proposalRecordsSchema,
}).strict();
/** What the steps found in one document. Written only when the person asks for it, and never used to match another document. */
export type RecipeExample = z.infer<typeof exampleSchema>;

export function recipeExample(run: DryRun, sourceHash: string | undefined, proposals: ProposalRecord[]): RecipeExample {
  return {
    ...(sourceHash ? { sourceHash } : {}), missingRequirements: run.missingRequirements,
    results: run.results.map(({ step, status, text, pageNumber }) => ({ step: step.id, status, ...(text === undefined ? {} : { text: text.slice(0, checkLimits.text) }), ...(pageNumber ? { pageNumber } : {}) })),
    proposals,
  };
}

function parseExample(value: unknown, checks: RecipeChecks): RecipeExample {
  const parsed = exampleSchema.safeParse(value); const ids = new Set(checks.steps.map((step) => step.id));
  if (!parsed.success || parsed.data.results.some((result) => !ids.delete(result.step))) throw new Error('The recipe has an invalid "example".');
  return parsed.data;
}

export type InspectionRecipe = {
  kind: typeof RECIPE_KIND;
  version: typeof RECIPE_VERSION | typeof CHECK_RECIPE_VERSION;
  name: string;
  instruction: string;
  labels: HumanLabelRule[];
  createdAt: string;
  checks?: RecipeChecks;
  example?: RecipeExample;
};

export function createRecipe(input: { name?: string; instruction: string; labels: HumanLabelRule[]; checks?: RecipeChecks }, now = new Date()): InspectionRecipe {
  const prepared = prepareHumanLabelRules(input.labels);
  if (prepared.issue) throw new Error(`The labels can't be saved yet: ${prepared.issue}.`);
  return {
    kind: RECIPE_KIND,
    version: input.checks ? CHECK_RECIPE_VERSION : RECIPE_VERSION,
    name: (input.name ?? '').trim().slice(0, recipeLimits.name) || 'Inspection recipe',
    instruction: input.instruction.trim().slice(0, recipeLimits.instruction),
    labels: prepared.rules,
    createdAt: now.toISOString(),
    ...(input.checks ? { checks: input.checks } : {}),
  };
}

const content = (recipe: InspectionRecipe) => JSON.stringify([recipe.name, recipe.instruction, recipe.labels, recipe.checks?.requires, recipe.checks?.steps]);

/** The recipe to write to a file. Changed steps get the next revision after the file they came from, so two files never share a revision with different content. */
export function nextRevision(recipe: InspectionRecipe, file: InspectionRecipe | null): InspectionRecipe {
  if (!recipe.checks || !file?.checks || file.checks.id !== recipe.checks.id) return recipe;
  if (content(recipe) === content(file)) {
    if (JSON.stringify(recipe.example) === JSON.stringify(file.example)) return file;
    // An example isn't part of the recipe: it keeps the revision, and one read from a file isn't passed on.
    const { example: _example, ...same } = file;
    return { ...same, ...(recipe.example ? { example: recipe.example } : {}) };
  }
  return { ...recipe, checks: { ...recipe.checks, revision: file.checks.revision + 1 } };
}

/** The text of a recipe file, refused when it would be too large to open again. */
export function recipeFileText(recipe: InspectionRecipe): string {
  const text = `${JSON.stringify(recipe, null, 2)}\n`;
  if (text.length > recipeLimits.bytes) throw new Error('This recipe file is too large.');
  return text;
}

export function recipeFileName(recipe: InspectionRecipe): string {
  const base = recipe.name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'recipe';
  return `${base}.recipe.json`;
}

/** Reads a recipe file. Anything that isn't a version 0 or 1 recipe within the limits is refused with a plain message. */
export function parseRecipe(text: string): InspectionRecipe {
  if (text.length > recipeLimits.bytes) throw new Error('This recipe file is too large.');
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error('This file is not a recipe (it is not valid JSON).'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('This file is not a recipe.');
  const record = value as Record<string, unknown>;
  if (record.kind !== RECIPE_KIND) throw new Error('This file is not a recipe.');
  if (record.version !== RECIPE_VERSION && record.version !== CHECK_RECIPE_VERSION) throw new Error(`This recipe uses version ${String(record.version)}, and this app reads versions ${RECIPE_VERSION} and ${CHECK_RECIPE_VERSION}.`);
  const instruction = typeof record.instruction === 'string' ? record.instruction : '';
  if (instruction.length > recipeLimits.instruction) throw new Error('The recipe instruction is too long.');
  if (!Array.isArray(record.labels)) throw new Error('The recipe has no label list.');
  if (record.labels.length > humanLabelRuleLimits.count) throw new Error(`The recipe has more than ${humanLabelRuleLimits.count} labels.`);
  const labels = record.labels.map((item) => {
    const label = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    return { name: typeof label.name === 'string' ? label.name : '', description: typeof label.description === 'string' ? label.description : '' };
  });
  const prepared = prepareHumanLabelRules(labels);
  if (prepared.issue) throw new Error(`The recipe labels can't be used: ${prepared.issue}.`);
  const checks = record.version === CHECK_RECIPE_VERSION ? parseChecks(record.checks) : undefined;
  return {
    kind: RECIPE_KIND,
    version: record.version,
    name: typeof record.name === 'string' ? record.name.slice(0, recipeLimits.name) : '',
    instruction,
    labels: prepared.rules,
    createdAt: typeof record.createdAt === 'string' ? record.createdAt.slice(0, 40) : '',
    ...(checks ? { checks, ...(record.example === undefined ? {} : { example: parseExample(record.example, checks) }) } : {}),
  };
}
