/**
 * "Redo this" intent (rewrite, redesign, port), sized by what is being redone and how much of it.
 * Input is NFC and lower-cased. Accented and unaccented Vietnamese plus English.
 */
export type RewriteWeight =
  /** A software system, or a whole part of one. */
  | 'high'
  /** "from scratch" / "toàn bộ" with no object named: heavy, but a guess. */
  | 'high_unnamed'
  | 'medium'
  | 'low'
  /** Prose: a sentence, an email, a title. */
  | 'text'
  /** A redo verb with neither object nor scope. */
  | 'unclear';

type ObjectKind = 'system' | 'part' | 'unit' | 'text';

const word = (body: string): string => `(?<![\\p{L}\\p{N}_])(?:${body})(?![\\p{L}\\p{N}_])`;

const REDO_VERBS =
  '(?:viết|làm|xây(?: dựng)?|thiết kế|tổ chức|cấu trúc) lại|(?:viet|lam|xay(?: dung)?|thiet ke|to chuc|cau truc) lai' +
  '|đập (?:đi )?(?:xây|làm|viết)(?: lại)?|dap (?:di )?(?:xay|lam|viet)(?: lai)?|tái cấu trúc|tai cau truc|đại tu|dai tu' +
  '|re-?writ(?:e|ing)|redo|rebuild|re-?implement|overhaul|revamp|redesign|restructure|re-?architect|refactor|start over';
const REDO_RE = new RegExp(word(REDO_VERBS), 'u');

/** "and" only starts a new clause when another redo verb follows it. */
const CLAUSE_SPLIT_RE = new RegExp(
  `[,;!?\\n]|\\.(?=\\s|$)|${word('rồi|sau đó|sau do|then')}|${word('và|and')}(?=\\s+(?:${REDO_VERBS}))`,
  'u',
);

const FRAMEWORK_WORDS = 'framework|ngôn ngữ|ngon ngu|language|stack|nền tảng|nen tang';
const FRAMEWORK_WORD_RE = new RegExp(word(FRAMEWORK_WORDS), 'u');

const PORT_VERB_RE = new RegExp(word('chuyển|chuyen|port|migrate|convert|switch|move'), 'u');
const PORT_TARGET_RE = new RegExp(
  word('sang|qua|to|onto') +
    '\\s+(?:dùng |dung |using )?(?:(?:một |mot |a |an |another |other )?(?:\\w+ )?' +
    word(FRAMEWORK_WORDS) +
    '|' +
    word(
      'react|vue|angular|svelte|next(?:\\.js|js)?|nuxt|express|fastify|nestjs|django|flask|fastapi|laravel|rails|spring|flutter|swift|kotlin|typescript|javascript|python|golang|go(?! (?:live|back))|rust|java|php',
    ) +
    ')',
  'u',
);

/** English nouns (including ones Vietnamese borrows), head-last: "system prompt". */
const ENGLISH_NOUNS: Readonly<Record<ObjectKind, string>> = {
  system: 'codebase|code base|application|app|backend|frontend|website|web|repository|repo|system|project|platform|engine|architecture|pipeline',
  part: 'module|service|component|package|layer|flow|page|api|sdk|library|bot|daemon|server|client|ui|database|schema|router|adapter|queue|dashboard',
  unit: 'function|method|file|class|line|test|script|query|regex|button|code block|snippet',
  text: 'email|mail|comment|sentence|paragraph|message|title|caption|description|prompt|post|readme|docs|documentation|report|cv|slogan|copy|content',
};

/** Vietnamese nouns, accented or not, head-first: "email cho hệ thống". */
const VIETNAMESE_NOUNS: Readonly<Record<ObjectKind, string>> = {
  system: 'hệ thống|he thong|dự án|du an|ứng dụng|ung dung|kiến trúc|kien truc|sản phẩm|san pham',
  part: 'phần|phan|tầng|luồng|luong|trang|màn hình|man hinh|giao diện|giao dien|thư viện|thu vien',
  unit: 'hàm|ham|biến|bien|tệp|dòng|dong|nút|đoạn code|doan code|đoạn mã',
  text: 'câu|đoạn|doan|bài|tin nhắn|tin nhan|tiêu đề|tieu de|mô tả|mo ta|chú thích|chu thich|thư|tài liệu|tai lieu|báo cáo|bao cao|kịch bản|kich ban|lời|loi chuc|thơ|nội dung|noi dung',
};

/** A backticked name or a code file path. */
const CODE_REF_RE = /`[^`\n]+`|[\w./-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|swift|rb|php|sh|sql|css|html|json|ya?ml)\b/gu;

/** Up to two unlisted words inside one English noun run: "content management system". */
const NOUN_GAP_RE = /^ (?:(?!(?:a|an|the|for|of|in|on|to|with|from|by|as|at|so|and|or|into|that|this|these|those|my|our|your|its|is|are|be|because|when|using|cho|trong|theo|sang|qua)\b)[a-z-]+ ){0,2}$/u;

const WHOLE_RE = new RegExp(
  [
    word('toàn bộ|toan bo|hoàn toàn|hoan toan|tất cả|tat ca|từ đầu|tu dau|từ số 0|tu so 0|entire|whole|all|everything|completely|from scratch|from the ground up|start over|đập|dap di'),
    // "an toàn" (safe), "kể cả" (even), "cả nhà" (everyone) and "hết lỗi" (bug-free) are not scope.
    `(?<!an )${word('toàn(?= (?:hệ thống|dự án|module|repo|app|trang))')}`,
    `(?<!kể )${word('cả(?! (?:nhà|team))')}`,
    `(?<!để )${word('hết(?! (?:lỗi|bug))')}`,
  ].join('|'),
  'u',
);

/** "dung" is unaccented "đừng", but also the end of "nội dung" and "ứng dụng" typed without marks. */
const NEGATED_RE =
  /(?<![\p{L}\p{N}_])(?:đừng(?: có)?|(?<!sao )không(?: cần| được| nên| muốn)?|khong(?: can| duoc| nen| muon)?|(?<!(?:ung|noi|nội) )dung|khỏi|chưa cần|(?<!why )don'?t|do not|no need to|without)(?:\s+(?:phải|to))?\s*$/u;
const DEFINITION_RE = /là gì|\bla gi\b|nghĩa là|\bwhat (?:is|does)\b|\bdifference between\b/u;
const BUILD_ARTIFACT_RE = /\brebuild\s+(?:the\s+)?(?:\w+\s+)?(?:index|cache|image|container)\b/u;

/** Heaviest first: the clause that asks for the most decides. */
const WEIGHT_ORDER: readonly RewriteWeight[] = ['high', 'high_unnamed', 'medium', 'low', 'text', 'unclear'];

interface FoundObject {
  kind: ObjectKind;
  start: number;
  end: number;
  english: boolean;
}

/** The thing being redone: the first noun, or the last one of an English noun run. */
function headObject(text: string): ObjectKind | undefined {
  // Paths are blanked so "src/app.ts" is not read as an app.
  const prose = text.replace(CODE_REF_RE, ' _ ');
  const found: FoundObject[] = [];
  for (const [nouns, english] of [[ENGLISH_NOUNS, true], [VIETNAMESE_NOUNS, false]] as const) {
    for (const kind of Object.keys(nouns) as ObjectKind[]) {
      for (const m of prose.matchAll(new RegExp(word(`(?:${nouns[kind]})s?`), 'gu'))) {
        found.push({ kind, start: m.index, end: m.index + m[0].length, english });
      }
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  let head = found[0];
  if (!head) return prose === text ? undefined : 'unit';
  for (const next of found.slice(1)) {
    if (head.english && next.english && next.start >= head.end && NOUN_GAP_RE.test(prose.slice(head.end, next.start))) {
      head = next;
    }
  }
  return head.kind;
}

function clauseWeight(clause: string): RewriteWeight | undefined {
  if (DEFINITION_RE.test(clause) || BUILD_ARTIFACT_RE.test(clause)) return undefined;

  const target = PORT_VERB_RE.test(clause) ? PORT_TARGET_RE.exec(clause) : null;
  const verb = REDO_RE.exec(clause) ?? (target ? PORT_VERB_RE.exec(clause) : null);
  if (!verb || NEGATED_RE.test(clause.slice(0, verb.index))) return undefined;

  // Prefer what follows the verb; "module thanh toán cần viết lại" names it first.
  const after = clause.slice(verb.index + verb[0].length);
  const object = headObject(after.split(PORT_TARGET_RE)[0]!) ?? headObject(clause.slice(0, verb.index));
  const whole = WHOLE_RE.test(clause);

  if (object === 'text') return 'text';
  if (object === 'unit') return whole || target ? 'medium' : 'low';
  if (object === 'system') return 'high';
  if (object === 'part') return whole || target ? 'high' : 'medium';
  if (/cho (?:hay|mượt|gọn|dễ hiểu|lịch sự)/u.test(after)) return 'text';
  // Nothing named: only a change of framework or stack is clearly large.
  const newStack = target !== null && FRAMEWORK_WORD_RE.test(target[0]);
  return whole || newStack ? 'high_unnamed' : 'unclear';
}

export function detectRewriteWeight(lower: string): RewriteWeight | undefined {
  let heaviest: RewriteWeight | undefined;
  for (const clause of lower.split(CLAUSE_SPLIT_RE)) {
    const weight = clauseWeight(clause);
    if (weight && (!heaviest || WEIGHT_ORDER.indexOf(weight) < WEIGHT_ORDER.indexOf(heaviest))) {
      heaviest = weight;
    }
  }
  return heaviest;
}
