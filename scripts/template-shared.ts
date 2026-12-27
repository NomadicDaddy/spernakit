#!/usr/bin/env bun
/**
 * Shared utilities for template drift detection and upgrade scripts.
 *
 * Extracted from check-template-drift.ts so both the drift checker and
 * upgrade script can reuse the same classification, normalization, and
 * comparison logic without duplication.
 *
 * This module is a facade: the implementation lives in scripts/lib/template/.
 * It exports only what check-template-drift.ts and template-sync-plan.ts import.
 */
export {
	classifyFile,
	enumerateTemplateFiles,
	loadAppBrandingValues,
	loadClassificationOverrides,
} from './lib/template/classify.ts';
export { type DeletionScan, scanTemplateDeletions } from './lib/template/deletions.ts';
export { checkFile, readTemplateContents } from './lib/template/drift.ts';
export { applyTemplateOverrides, loadTemplateOverrides } from './lib/template/overrides.ts';
export {
	gitTagExists,
	isSpernakitItself,
	readLocalFile,
	readSpernakitVersion,
	resolveSpernakitPath,
} from './lib/template/repo.ts';
export { printReport, printRetainedDeletions } from './lib/template/report.ts';
export { normalizeLineEndings } from './lib/template/text.ts';
export { type DriftCategory, type FileResult } from './lib/template/types.ts';
