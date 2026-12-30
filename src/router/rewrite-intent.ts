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

const REDO_RE = new RegExp(
  word(
    '(?:viết|làm|xây(?: dựng)?|thiết kế|tổ chức|cấu trúc) lại|(?:viet|lam|xay(?: dung)?|thiet ke|to chuc|cau truc) lai' +
      '|đập (?:đi )?(?:xây|làm|viết)(?: lại)?|dap (?:di )?(?:xay|lam|viet)(?: lai)?|tái cấu trúc|tai cau truc|đại tu|dai tu' +
      '|re-?writ(?:e|ing)|redo|rebuild|re-?implement|overhaul|revamp|redesign|restructure|re-?architect|refactor|start over',
  ),
  'u',
);

const PORT_VERB_RE = new RegExp(word('chuyển|chuyen|port|migrate|convert|switch|move'), 'u');
const PORT_TARGET_RE = new RegExp(
  word('sang|qua|to|onto') +
    '\\s+(?:dùng |dung |using )?(?:(?:một |mot |a |an |another |other )?(?:\\w+ )?' +
    word('framework|ngôn ngữ|ngon ngu|language|stack|nền tảng|nen tang') +
    '|' +
    word(
      'react|vue|angular|svelte|next(?:\\.js|js)?|nuxt|express|fastify|nestjs|django|flask|fastapi|laravel|rails|spring|flutter|swift|kotlin|typescript|javascript|python|golang|rust|java|php',
    ) +
    ')',
  'u',
);

const OBJECT_WORDS: Readonly<Record<ObjectKind, string>> = {
  system:
    'hệ thống|he thong|dự án|du an|ứng dụng|ung dung|kiến trúc|kien truc|sản phẩm|san pham|codebase|code base|application|app|backend|frontend|website|web|repository|repo|system|project|platform|engine|architecture|pipeline',
  part: 'module|service|component|package|layer|phần|phan|tầng|luồng|luong|flow|trang|page|màn hình|man hinh|giao diện|giao dien|api|sdk|library|thư viện|thu vien|bot|daemon|server|client|ui|database|schema|router|adapter|queue|dashboard',
  unit: 'hàm|ham|function|method|biến|bien|file|tệp|class|dòng|dong|line|test|script|query|regex|button|nút|đoạn code|doan code|đoạn mã|code block',
  text: 'câu|đoạn|doan|bài|email|mail|tin nhắn|tin nhan|tiêu đề|tieu de|mô tả|mo ta|chú thích|chu thich|comment|sentence|paragraph|message|title|caption|description|prompt|post|thư|readme|tài liệu|tai lieu|docs|documentation|báo cáo|bao cao|report|cv|kịch bản|kich ban|lời|loi chuc|thơ|slogan|copy|content|nội dung|noi dung',
};

const WHOLE_RE = new RegExp(
  word(
    'toàn bộ|toan bo|toàn|hoàn toàn|hoan toan|cả|tất cả|tat ca|hết|sạch|từ đầu|tu dau|từ số 0|tu so 0|entire|whole|all|everything|completely|from scratch|from the ground up|start over|đập|dap di',
  ),
  'u',
);

const NEGATED_RE = /(?<![\p{L}\p{N}_])(?:đừng|dung|không cần|khong can|khỏi|chưa cần|không được|don'?t|do not|no need to|without)(?:\s+(?:phải|to))?\s*$/u;
const DEFINITION_RE = /là gì|\bla gi\b|nghĩa là|\bwhat (?:is|does)\b|\bdifference between\b/u;
const BUILD_ARTIFACT_RE = /\brebuild\s+(?:the\s+)?(?:\w+\s+)?(?:index|cache|image|container)\b/u;

interface FoundObject {
  kind: ObjectKind;
  start: number;
  end: number;
  english: boolean;
}

/**
 * The thing being redone. Vietnamese puts the head noun first ("email cho hệ thống"),
 * English puts it last in a noun run ("system prompt", "message queue service").
 */
function headObject(text: string): ObjectKind | undefined {
  const found: FoundObject[] = [];
  for (const kind of Object.keys(OBJECT_WORDS) as ObjectKind[]) {
    for (const m of text.matchAll(new RegExp(word(`(?:${OBJECT_WORDS[kind]})s?`), 'gu'))) {
      found.push({ kind, start: m.index, end: m.index + m[0].length, english: /^[a-z ]+$/.test(m[0]) });
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  let head = found[0];
  if (!head) return undefined;
  for (const next of found.slice(1)) {
    if (head.english && next.english && next.start >= head.end && text.slice(head.end, next.start) === ' ') {
      head = next;
    }
  }
  return head.kind;
}

export function detectRewriteWeight(lower: string): RewriteWeight | undefined {
  if (DEFINITION_RE.test(lower) || BUILD_ARTIFACT_RE.test(lower)) return undefined;

  for (const clause of lower.split(/[,;!?\n]|\.(?=\s|$)/u)) {
    const isPort = PORT_VERB_RE.test(clause) && PORT_TARGET_RE.test(clause);
    const redo = REDO_RE.exec(clause);
    const verb = redo ?? (isPort ? PORT_VERB_RE.exec(clause) : null);
    if (!verb || NEGATED_RE.test(clause.slice(0, verb.index))) continue;

    // Prefer what follows the verb; "module thanh toán cần viết lại" names it first.
    const after = clause.slice(verb.index + verb[0].length);
    const object = headObject(after.split(PORT_TARGET_RE)[0]!) ?? headObject(clause.slice(0, verb.index));
    const whole = WHOLE_RE.test(clause);

    if (object === 'text') return 'text';
    if (object === 'unit') return whole || isPort ? 'medium' : 'low';
    if (isPort || object === 'system') return 'high';
    if (object === 'part') return whole ? 'high' : 'medium';
    if (/cho (?:hay|mượt|gọn|dễ hiểu|lịch sự)/u.test(after)) return 'text';
    return whole ? 'high_unnamed' : 'unclear';
  }
  return undefined;
}
