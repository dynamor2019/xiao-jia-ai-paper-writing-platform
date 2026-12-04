import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

const EVIDENCE_FILE = 'milestones/literature-evidence.json';
const literatureDesign = /^(literature-(analysis|review)|systematic-review|scoping-review|theoretical|conceptual)$/i;

/** Read a project-owned evidence file and reject paths and links outside the project. */
function readProjectFile(root, name) {
  const path = realpathSync(resolve(root, name));
  const rel = relative(root, path);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw new Error('证据文件须位于当前论文项目内');
  return readFileSync(path);
}

/** Return the fixed evidence path for an explicitly declared literature study. */
export function isLiteratureStudy(project, resultsFile) {
  try {
    const manifest = JSON.parse(readFileSync(join(project, 'milestones', 'reproducibility', 'empirical-manifest.json'), 'utf8'));
    if (manifest.design) return literatureDesign.test(String(manifest.design).trim());
  } catch {}
  if (/(?:^|[/\\])literature-(?:results|synthesis)\.json$/i.test(resultsFile || '')) return true;
  try {
    const { selected } = JSON.parse(readFileSync(join(project, '.dsh-state', 'topic-discovery.json'), 'utf8'));
    return /文献分析|理论建构|叙述性综述|literature analysis|narrative review|theory building/i.test(selected?.method || '')
      && !/系统综述|systematic review|meta.analysis|结合问卷|结合访谈|另行实验/i.test(selected?.method || '');
  } catch { return false; }
}

/** Automatically synthesize abstracts only for conceptual and narrative designs. */
export function canPrepareAbstractSynthesis(project) {
  try {
    const { design } = JSON.parse(readFileSync(join(project, 'milestones', 'reproducibility', 'empirical-manifest.json'), 'utf8'));
    if (design) return /^(literature-analysis|theoretical|conceptual)$/i.test(String(design).trim());
  } catch {}
  try {
    const { selected } = JSON.parse(readFileSync(join(project, '.dsh-state', 'topic-discovery.json'), 'utf8'));
    return /文献分析|理论建构|叙述性综述|literature analysis|narrative review|theory building/i.test(selected?.method || '')
      && !/系统综述|systematic review|meta.analysis|结合问卷|结合访谈|另行实验/i.test(selected?.method || '');
  } catch { return false; }
}

/** Check traceability from the frozen selection rules to each result's source passages. */
export function auditLiteratureEvidence(project, resultsFile) {
  if (!isLiteratureStudy(project, resultsFile)) return { applies: false, passed: true };
  try {
    const root = realpathSync(project);
    const bytes = readProjectFile(root, resultsFile);
    const claims = JSON.parse(bytes.toString('utf8'));
    const evidence = JSON.parse(readProjectFile(root, EVIDENCE_FILE).toString('utf8'));
    if (evidence.resultSha256 !== createHash('sha256').update(bytes).digest('hex')) throw new Error('证据清单未绑定当前结果版本');
    if (!evidence.selectionMethod?.trim() || !Array.isArray(evidence.screening) || !Array.isArray(evidence.extractions)) {
      throw new Error('缺少文献筛选方法、逐篇筛选记录或原文提取记录');
    }
    const included = screenedStudies(evidence.screening);
    const extracted = extractedPassages(root, evidence.extractions, included);
    if (new Set(extracted.values()).size < 2) throw new Error('至少需要两篇独立来源的可核查摘录，才能开展跨文献综合');
    if (!Array.isArray(claims) || claims.length === 0 || !validateClaims(claims, extracted)) {
      throw new Error('每条研究发现须绑定原文提取编号，且至少一条综合发现须关联两篇来源');
    }
    return { applies: true, passed: true };
  } catch (error) {
    const reason = error.code === 'ENOENT' ? '缺少证据清单、结果或原文文件' : error.message;
    return { applies: true, passed: false, detail: `研究证据待补：${reason}。补齐 ${EVIDENCE_FILE} 的筛选、原文提取和综合证据。` };
  }
}

/** Require an explicit reason for each included or excluded study. */
function screenedStudies(rows) {
  const seen = new Set();
  const included = new Set();
  for (const row of rows) {
    if (!row.studyId?.trim() || seen.has(row.studyId) || !row.reason?.trim() || !['included', 'excluded'].includes(row.decision)) {
      throw new Error('文献筛选记录缺少唯一编号、决定或理由');
    }
    seen.add(row.studyId);
    if (row.decision === 'included') included.add(row.studyId);
  }
  return included;
}

/** Bind a unique extraction to a hash-checked original text and a literal passage. */
function extractedPassages(root, rows, included) {
  const extracted = new Map();
  const normalize = (text) => text.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const sourceOwners = new Map();
  for (const row of rows) {
    if (!row.id?.trim() || extracted.has(row.id) || !included.has(row.studyId) || normalize(row.quote || '').length < 25
      || !row.locator?.trim() || !row.finding?.trim() || !row.limitations?.trim()) throw new Error('原文提取缺少来源、位置、发现或局限');
    const source = readProjectFile(root, row.sourceFile);
    const hash = createHash('sha256').update(source).digest('hex');
    if (hash !== row.sourceSha256 || !normalize(source.toString('utf8')).includes(normalize(row.quote))) throw new Error(`原文摘录无法核对：${row.id}`);
    if (sourceOwners.has(hash) && sourceOwners.get(hash) !== row.studyId) throw new Error('同一原文不能作为多篇独立来源');
    sourceOwners.set(hash, row.studyId);
    extracted.set(row.id, row.studyId);
  }
  return extracted;
}

/** Require traceable findings and a genuine cross-study evidence mapping. */
function validateClaims(claims, extracted) {
  let crossStudy = false;
  const seen = new Set();
  for (const row of claims) {
    if (!row.claim_id?.trim() || seen.has(row.claim_id) || !row.claim_text?.trim()
      || !Array.isArray(row.extraction_rows) || !row.extraction_rows.length || !Array.isArray(row.source_study_ids)) return false;
    seen.add(row.claim_id);
    const studies = new Set(row.extraction_rows.map((id) => extracted.get(id)));
    if (studies.has(undefined) || studies.size !== new Set(row.source_study_ids).size || !row.source_study_ids.every((id) => studies.has(id))) return false;
    if (studies.size > 1) crossStudy = true;
  }
  return crossStudy;
}
