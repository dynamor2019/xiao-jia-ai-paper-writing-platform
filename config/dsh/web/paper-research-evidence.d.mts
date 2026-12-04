export function isLiteratureStudy(project: string, resultsFile?: string): boolean;
export function canPrepareAbstractSynthesis(project: string): boolean;
export function auditLiteratureEvidence(project: string, resultsFile?: string): { applies: boolean; passed: boolean; detail?: string };
