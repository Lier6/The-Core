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
  '|re-?writ(?:e|es|ing|ten)|re-?wrote|redo(?:es|ing|ne)?|rebuil(?:d|ds|ding|t)|re-?implement(?:s|ing|ed)?|overhaul(?:s|ing|ed)?|revamp(?:s|ing|ed)?|redesign(?:s|ing|ed)?|restructur(?:e|es|ing|ed)|re-?architect(?:s|ing|ed)?|refactor(?:s|ing|ed)?|start(?:s|ing)? over';
const PORT_VERBS = 'chuyển|chuyen|port|migrate|convert|switch|move';
const REDO_GLOBAL_RE = new RegExp(word(REDO_VERBS), 'gu');
const PORT_VERB_RE = new RegExp(word(PORT_VERBS), 'u');
const PORT_VERB_GLOBAL_RE = new RegExp(word(PORT_VERBS), 'gu');

const CONTRAST_FILLER = '(?:(?:hãy|hay|nên|nen|cứ|cu|chỉ|chi|just|please|actually|rather|instead)\\s+){0,2}';
/** "so rewrite", "so please/let's/we should rewrite" ask for the work; "so we can …" states a goal. */
const SO_LEAD =
  '(?:(?:now|please|just|actually|simply|better)\\s+){0,2}' +
  "(?:(?:let'?s|let us|(?:we|you|i)(?:\\s+(?:should|must|need to|have to|ought to|better)|'ll|\\s+will))\\s+)?" +
  '(?:(?:just|please|simply|completely|entirely|fully)\\s+){0,2}';
/** "and"/"or", "so" and contrast words only split when another redo/port verb follows. Captured: split() keeps it. */
const CLAUSE_SPLIT_RE = new RegExp(
  `([,;!?\\n]|\\.(?=\\s|$)|${word('rồi|roi|sau đó|sau do|then')}|${word('và|and|hoặc|hoac|or|hay')}(?=\\s+(?:${REDO_VERBS}|${PORT_VERBS}))|${word('so')}(?=\\s+${SO_LEAD}(?:${REDO_VERBS}|${PORT_VERBS}))|${word('mà|ma|nhưng|nhung|but|instead')}(?=\\s+${CONTRAST_FILLER}(?:${REDO_VERBS}|${PORT_VERBS})))`,
  'u',
);
/** Separators across which a trailing scope-only phrase merges into the previous clause. */
const LINKING_RE = /^(?:,|và|and)$/u;
/** Separators across which a clause can inherit the previous clause's object. */
const INHERIT_RE = /^(?:,|và|and|hoặc|hoac|or|hay|mà|ma|nhưng|nhung|but|instead|then|rồi|roi|sau đó|sau do|so)$/u;
/** Conjunctions across which a refusal covers both verbs: "đừng refactor và/hoặc viết lại". */
const NEGATION_CARRY_RE = /^(?:và|and|hoặc|hoac|or|hay)$/u;
/** A clause that is nothing but a scope, "…, toàn bộ luôn": it belongs to the clause before. */
const SCOPE_ONLY_RE =
  /^\s*(?:toàn bộ|toan bo|hoàn toàn|hoan toan|tất cả|tat ca|từ đầu|tu dau|completely|entirely|all of it|from scratch)(?:\s+(?:luôn|luon|đi|di|nhé|nhe|nha|please)){0,3}\s*$/u;
/** What follows these states a condition or a goal, not what is being redone. "tu so 0" is "from zero". */
const ASIDE_RE = new RegExp(word('but|until|(?<!tu )so(?! (?:0|voi))|nhưng|để|đến khi|den khi'), 'u');

const FRAMEWORK_WORDS = 'framework|ngôn ngữ|ngon ngu|language|stack|nền tảng|nen tang';
const FRAMEWORK_WORD_RE = new RegExp(word(FRAMEWORK_WORDS), 'u');

const PORT_TARGET_RE = new RegExp(
  word('sang|qua|to|onto') +
    '\\s+(?:dùng |dung |using )?(?:(?:một |mot |a |an |another |other )?(?:\\w+ )?' +
    word(FRAMEWORK_WORDS) +
    '|' +
    word(
      'react(?!\\s+(?:to\\s+(?:the|a|an|user|clicks?|changes?|events?|input|hover|scroll)|on\\s+(?:hover|click|scroll))(?![a-z]))|vue|angular|svelte|next(?:\\.js|js|(?!\\s+(?:week|sprint|month|year|day|quarter|release|step|page|tab|section|screen|column|row|line|item|version|phase|stage|milestone|time|to|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\\b))|nuxt|express(?:\\.js|js|(?!\\s+(?:checkout|delivery|shipping|mail|lane|mode)\\b))|fastify|nestjs|django|flask|fastapi|laravel|rails|spring(?!\\s+(?:\\d{4}|break|sale|campaign|collection|release|quarter|cleaning)\\b)|flutter|swift|kotlin|typescript|javascript|python|golang|(?:(?<=(?:sang|qua|dùng|dung|using)\\s{1,3})go(?!-)|go(?!-)(?=$|[,.!?;:)]|\\s+(?:and|or|from|for|instead|before|after|so|but|because|lang(?:uage)?|code|v?\\d)(?![\\p{L}\\p{N}_])))|rust|java|php',
    ) +
    ')',
  'u',
);

/** English nouns (including ones Vietnamese borrows), head-last: "system prompt". */
const ENGLISH_NOUNS: Readonly<Record<ObjectKind, string>> = {
  system: 'codebase|code base|application|app|backend|frontend|website|web|repository|repo|system|project|platform|engine|architecture|pipeline',
  part: 'module|service|component|package|layer|flow|page|api|sdk|library|bot|daemon|server|client|ui|database|schema|router|adapter|queue|dashboard|logic|feature|parser|handler|controller|manager|worker|scheduler|generator',
  unit: 'function|method|file|class|line|test|script|query|regex|button|code block|snippet|validator|formatter|serializer|helper',
  text: 'email|mail|comment|sentence|paragraph|message|title|caption|description|prompt|post|readme|docs|documentation|report|cv|slogan|copy|content',
};

/** Vietnamese nouns, accented or not, head-first: "email cho hệ thống". */
const VIETNAMESE_NOUNS: Readonly<Record<ObjectKind, string>> = {
  system: 'phần mềm|phan mem|hệ thống|he thong|dự án|du an|ứng dụng|ung dung|kiến trúc|kien truc|sản phẩm|san pham',
  part: 'thư mục|thu muc|chức năng|chuc nang|tính năng|tinh nang|phần|phan|tầng|luồng|luong|trang|màn hình|man hinh|giao diện|giao dien|thư viện|thu vien',
  unit: 'bài test|bai test|câu query|cau query|hàm|ham|biến|bien|tệp|dòng|dong|nút|đoạn code|doan code|đoạn logic|doan logic|đoạn mã',
  text: 'câu|đoạn|doan|bài|tin nhắn|tin nhan|tiêu đề|tieu de|mô tả|mo ta|chú thích|chu thich|thư|tài liệu|tai lieu|báo cáo|bao cao|kịch bản|kich ban|lời|loi chuc|thơ|nội dung|noi dung',
};

const NOUN_MATCHERS: readonly { kind: ObjectKind; english: boolean; re: RegExp }[] = [
  ...(['system', 'part', 'unit', 'text'] as const).map((kind) => ({
    kind,
    english: true,
    re: new RegExp(word(`(?:${ENGLISH_NOUNS[kind]})s?`), 'gu'),
  })),
  ...(['system', 'part', 'unit', 'text'] as const).map((kind) => ({
    kind,
    english: false,
    re: new RegExp(word(`(?:${VIETNAMESE_NOUNS[kind]})s?`), 'gu'),
  })),
];

/** A backticked name or a code file path. A path only starts at a token start, which keeps this linear. */
const CODE_REF_RE = /`[^`\n]+`|(?<![\w./-])[\w./-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|swift|rb|php|sh|sql|css|html|json|ya?ml)\b/gu;
/** Written like files, but they name a technology. With a directory ("src/vue.js") they are files. */
const FRAMEWORK_FILE_NAMES = /^(?:node|vue|react|next|nuxt|express|nest|three|d3|chart)\.js$/u;
const blankCodeRefs = (text: string): string =>
  text.replace(CODE_REF_RE, (ref) => (FRAMEWORK_FILE_NAMES.test(ref) ? ref : ' _ '));

/** Up to two unlisted English modifiers inside one noun run: "content management system", "email sending logic". */
/** Short words that never modify an English noun run (including unaccented Vietnamese ones). */
const NOT_MODIFIERS =
  'a|an|the|for|of|in|on|to|with|from|by|as|at|so|and|or|into|that|this|these|those|my|our|your|its|is|are|be|because|when|using|cho|trong|theo|sang|qua|cua|ve|tu|den|bang|voi|tren|duoi|nay|do|kia|gui|xu|ly|tao|doc|xem|tinh|luu|xuat|nhap|chay|loc|sua|xoa|them';
const NOUN_GAP_RE = new RegExp(`^(?:'s|')? (?:(?!(?:${NOT_MODIFIERS})\\b)[a-z-]+ ){0,2}$`, 'u');

/** Words that may sit between a redo verb and a direct prose object ("viết lại toàn bộ đoạn này"). */
const DIRECT_TEXT_LEAD_RE =
  /^\s*(?:(?:the|a|an|this|that|these|those|my|our|your|its|whole|entire|all|full|short|long|new|better|toàn bộ|toan bo|tất cả|tat ca|từ đầu|tu dau|từ số 0|tu so 0|cả|hết|het|một|mot|1|cái|cai|các|cac|mấy|những|nhung|giúp|giup|giùm|gium|hộ|ho|cho|mình|minh|tôi|toi|bạn|ban|em|anh|lại|lai|đi|di|nhé|nha)\s+){0,4}$/u;

const WHOLE_RE = new RegExp(
  [
    word('toàn bộ|toan bo|hoàn toàn|hoan toan|từ đầu|tu dau|từ số 0|tu so 0|entire|whole|everything|completely|from scratch|from the ground up|start over|đập|dap di'),
    // "an toàn" (safe), "tính toán" (calculate), "thanh toán" (payment), "kể cả" (even), "tất cả" (handled below), "cả nhà" (everyone) and "hết lỗi" (bug-free) are not scope.
    `(?<!an |tính |tinh |thanh )${word('toàn|toan')}(?= (?:hệ thống|he thong|dự án|du an|module|repo|app|trang)(?![\\p{L}]))`,
    `(?<!kể |giá |tất |tat )${word('cả(?! (?:nhà|team))')}`,
    // "hết" / "het" also means "expired" or "no more": count it after "lại"/"lai", before a port target or at the end.
    `${word('hết|het')}(?! (?:hạn|han|lỗi|loi|bug))(?:(?<=(?:lại hết|lai het))|(?= (?:sang|qua)(?![\\p{L}]))|(?=(?: (?:luôn|luon|đi|di|nhé|nhe|nha)){0,3}[.\\s]{0,20}$))`,
  ].join('|'),
  'u',
);

/** "all" also counts things in the data ("handles all requests"), so it is whole scope only where ALL_SCOPE_RES say. */
// "all tests pass" is a success condition; "for all users", "at all", "of all" are not whole scope.
const ALL = `(?:(?<!(?:at|after|above|for|of) )${word('all(?! (?:(?:the )?(?:existing )?tests? (?:still )?(?:pass|passes|are green)|(?:users|clients|customers|roles|devices|browsers|platforms|edge cases|cases)(?![\\p{L}])))')}|${word('tất cả|tat ca')})`;
const REDOABLE_NOUNS = (['system', 'part', 'unit'] as const)
  .flatMap((kind) => [ENGLISH_NOUNS[kind], VIETNAMESE_NOUNS[kind]])
  .join('|');
/** Right after the verb: "rewrite it all", "viết lại giúp mình tất cả". */
const ALL_AFTER_VERB_RE = new RegExp(`^\\s*(?:(?:it|them|giúp|giup|giùm|gium|hộ|cho|mình|minh)\\s+){0,3}${ALL}`, 'u');
const ALL_SCOPE_RES: readonly RegExp[] = [
  // Right before the thing being redone: "all of the old auth modules", "tất cả các module".
  new RegExp(
    `${ALL}\\s+(?:(?:the|of|our|my|your|its|these|those|các|cac|những|nhung|mấy)\\s+){0,3}(?:(?!(?:${NOT_MODIFIERS})\\b)[a-z-]+\\s+){0,2}${word(`(?:${REDOABLE_NOUNS})s?`)}`,
    'u',
  ),
  // At the end of the clause: "viết lại module, tất cả luôn".
  new RegExp(`${ALL}(?:\\s+(?:luôn|luon|đi|di|nhé|nhe|nha|please)){0,3}[.\\s]{0,20}$`, 'u'),
];

/** "sao mình không…" and "why … don't" propose the work instead of refusing it. */
const SUGGESTION_RE =
  /(?<![\p{L}\p{N}_])(?:sao(?:\s+(?:mình|minh|ta|chúng ta|chung ta|bạn|ban|mà|lại)){0,3}\s+(?:không|khong)(?:\s+(?:thử|thu|cứ|cu))?|why(?:\s+\w+){0,2}\s+don'?t(?:\s+(?:we|you))?)\s*$/u;

/** "chạy không được nên viết lại" reports a failure ("…, so rewrite"), it does not forbid. */
const VI_NEG_GAP =
  '(?:\\s+(?:có|co|cần|can|(?:được|duoc)(?!\\s+(?:nên|nen)\\s)|nên|nen|muốn|muon|phải|phai|bạn|ban|mình|minh|tôi|toi|tự|tu|ý|y|tiện|tien|tùy|tuy|động|dong|vội|voi|vàng|vang|cố|co|chỉ|chi|hoàn toàn|hoan toan|bao|giờ|gio|phép|phep|đi|di|lại|lai|thử|thu|ngay)){0,4}';
const EN_NEG_GAP =
  '(?:\\s+(?:want|need|have|try|trying|plan|planning|going|supposed|intend|intending|you|me|us|even|just|ever|yet|really|actually|completely|entirely|fully|blindly|automatically|silently|accidentally|bother|attempt|to|be)){0,4}';

/** "dung" is unaccented "đừng", but also the end of "nội dung", "ứng dụng", "xây dựng", "sử dụng", etc. */
const NEGATED_RE = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:(?:đừng|không|khong|(?<!(?:ung|noi|nội|su|ap|tac|xay|xây|(?<!(?:cac|các|moi|mọi) )nguoi|tin|hinh|tuyen|tieu|chan|chân|cong|chuyen|thong|van|tan|huu|kha|gia|dan) )dung|khỏi|khoi|chưa|chua|tránh|tranh|thay vì|thay vi|cấm|ngừng|ngung)${VI_NEG_GAP}|(?:don'?t|do not|doesn'?t|does not|didn'?t|did not|won'?t|will not|wouldn'?t|would not|shouldn'?t|should not|mustn'?t|must not|can'?t|cannot|never|no need|without|avoid|instead of|rather than|stop)${EN_NEG_GAP})\\s*$`,
  'u',
);

/** Asking what the redo verb itself means, rather than asking to redo something ("refactor là gì", "what does rewrite mean"). */
const DEF_BEFORE_RE =
  /(?:\b(?:what\s+(?:is|does|are)|meaning\s+of|definition\s+of)\s*(?:["'`]|(?:a|an|the|to)\s+){0,2}|\bdifference\s+between\b[^,;.!?]{0,40})$/u;
const DEF_AFTER_RE =
  /^\s*(?:["'`]\s*)?(?:(?:từ đầu|tu dau|from scratch|the ground up)\s+)?(?:là gì|la gi|nghĩa là|nghia la)(?![\p{L}\p{N}_])/u;

/** "write a commit message for the … refactor": the redo is what the text is about, not the request. */
const TEXT_ABOUT_RE = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:viết|viet|soạn|soan|ghi|tạo|tao|write|draft|compose|prepare)\\s+(?:\\S+\\s+){0,3}?` +
    '(?:commit message|commit msg|pr description|mô tả pr|mo ta pr|changelog|release notes?|email|thông báo|thong bao|báo cáo|bao cao|tài liệu|tai lieu|docs|summary|tóm tắt|tom tat)' +
    '\\s+(?:cho|về|ve|for|about|on|describing)\\s+(?:(?!(?:để|to|and|và|va)\\s)\\S+\\s+){0,3}$',
  'u',
);

/** Running a build again, unless the artifact word only qualifies code: "rebuild the cache layer". */
const BUILD_ARTIFACT_RE =
  /^rebuil(?:d|ds|ding|t)\s+(?:the\s+)?(?:\w+\s+)?(?:index|cache|image|container)\b(?!(?:\s+(?:index|cache|image|container)){0,3}\s+(?:service|layer|module|system|component|pipeline|server|library)\b)/u;

/** "không chỉ …" / "don't just …" ask for more than the verb, they do not refuse it. */
const MORE_THAN_RE = /(?<![\p{L}\p{N}_])(?:không chỉ|khong chi|đừng chỉ|don'?t just|do not just|not just)\s*$/u;

/** "undo/redo", "nút redo" and "redo button" name a feature; nothing is being redone. */
const REDO_NOUN_RE =
  /(?<![\p{L}\p{N}_])(?:undo\s{0,3}(?:\/|,|&|and|và|va)\s{0,3}redo|(?:nút|nut)\s+redo|redo\s+(?:button|stack|history))(?![\p{L}\p{N}_])/gu;
/**
 * "URL rewrite" and "rewrite rule(s)" name a routing config. Without a lead-in that makes it a noun
 * ("nginx …", "the …", "fix …", "… for the site"), "rewrite proxy server" is a request.
 */
const REWRITE_NOUN_LEAD =
  'url|nginx|apache|caddy|haproxy|cloudflare|traefik|iis|htaccess|http|route|path' +
  '|a|an|the|this|that|these|those|my|our|your|its|(?<!of )all|some|any|no|new|old|existing|broken|custom|các|cac|những|nhung|mấy' +
  '|fix|add|update|check|debug|remove|delete|drop|edit|read|list|show|inspect|test|verify|enable|disable|configure|create|write|parse|load|clear|clean|review|audit|explain|find|search|see|view|get|print|dump|change|modify|adjust|keep' +
  '|sửa|sua|thêm|them|xóa|xoa|bỏ|bo|kiểm tra(?: lại)?|kiem tra(?: lai)?|xem|đọc|doc|tìm|tim|cập nhật|cap nhat|chỉnh|chinh|bật|bat|tắt|tat|tạo|tao|viết|viet' +
  '|in|of|for|on|with|about|from|into|using|via|trong|của|cua|cho|về|ve|với|voi|ở';
const REWRITE_NOUN_RE = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:url\\s+rewrites?|(?<=(?<![\\p{L}\\p{N}_])(?:${REWRITE_NOUN_LEAD})\\s{1,3})rewrites?\\s+(?:rules?|configs?|configuration|directives?|middleware|proxy|table|maps?)|rewrites?\\s+directives?(?=\\s+(?:for|in|of)(?![\\p{L}\\p{N}_]))|rewrites?\\s+rules?(?=\\s+(?:for|in|of)\\s+[^,;.!?\\n]{1,60}\\b(?:is|are|was|were|don'?t|doesn'?t|didn'?t|won'?t|can'?t|fail(?:s|ed)?|break(?:s|ing)?|broke|broken|cause(?:s|d)?|work(?:s|ed|ing)?|seem(?:s)?|look(?:s)?)\\b))(?![\\p{L}\\p{N}_])`,
  'gu',
);
/** "rebuild the project and run tests" runs the build again. */
const REBUILD_AND_RUN_RE =
  /(?<![\p{L}\p{N}_])rebuil(?:d|ds|ding|t)(?=\s+(?:the\s+)?(?:project|app|repo)(?:\s{0,3},)?\s+(?:(?:and|then|và|rồi|roi)\s+){0,2}(?:run(?:s|ning)?|test(?:s|ing)?|(?:re-?)?deploy(?:s|ing)?|restart(?:s|ing)?|commit(?:s|ting)?|push(?:es|ing)?|publish(?:es|ing)?|chạy|chay)(?![\p{L}\p{N}_-]))/gu;

/** How far past a verb its object and scope are looked for. Keeps many-verb prompts linear. */
const VERB_WINDOW = 400;

function textAfterVerb(clause: string, end: number): string {
  if (clause.length - end <= VERB_WINDOW) return clause.slice(end);
  const window = clause.slice(end, end + VERB_WINDOW);
  const space = window.lastIndexOf(' ');
  return space > 0 ? window.slice(0, space) : window;
}

/** Heaviest first: the clause that asks for the most decides. */
const WEIGHT_ORDER: readonly RewriteWeight[] = ['high', 'high_unnamed', 'medium', 'low', 'text', 'unclear'];

const pickHeavier = (a: RewriteWeight | undefined, b: RewriteWeight | undefined): RewriteWeight | undefined => {
  if (!b) return a;
  if (!a) return b;
  return WEIGHT_ORDER.indexOf(b) < WEIGHT_ORDER.indexOf(a) ? b : a;
};

interface FoundObject {
  kind: ObjectKind;
  start: number;
  end: number;
  english: boolean;
}

interface HeadMatch {
  kind: ObjectKind;
  /** What precedes the noun (or English noun run). Cut from the ref-blanked text, so its offsets hold. */
  lead: string;
}

/** "`parseDate` in the app": the leading ref is the object, what follows only says where it is. */
const LEADING_REF_RE =
  /^\s*(?:(?:the|this|that|these|those|my|our|your|its|toàn bộ|toan bo|cả)\s+){0,3}_\s+(?:in|of|from|for|trong|của|cua|ở|cho)(?![\p{L}\p{N}_])/u;

const CONTAINER_PREP_RE = new RegExp(word('in|of|for|from|on|trong|của|cua|ở'), 'u');
const NON_OBJECT_PHRASES_RE = new RegExp(word('toàn bộ|toan bo|tất cả|tat ca|hoàn toàn|hoan toan'), 'gu');
const NON_OBJECT_WORDS = new Set([
  'the', 'a', 'an', 'this', 'that', 'these', 'those', 'my', 'our', 'your', 'its',
  'all', 'everything', 'every', 'whole', 'entire', 'full', 'most',
  'completely', 'entirely', 'fully', 'totally',
  'it', 'them', 'what', 'which', 'who', 'is', 'are', 'was', 'were', 'be', 'being', 'been',
  'toàn', 'toan', 'cả', 'hết', 'het', 'cái', 'cai', 'các', 'cac', 'những', 'nhung', 'mấy', 'một', 'mot',
  'giúp', 'giup', 'giùm', 'gium', 'hộ', 'ho', 'cho', 'mình', 'minh', 'tôi', 'toi', 'bạn', 'ban', 'em', 'anh',
  'lại', 'lai', 'đi', 'di', 'nhé', 'nhe', 'nha',
  'please', 'just', 'only', 'really', 'also', 'too', 'here', 'there',
]);

function isContainerNoun(prose: string, nounStart: number): boolean {
  const prefix = prose.slice(0, nounStart);
  const prep = CONTAINER_PREP_RE.exec(prefix);
  if (!prep) return false;
  const beforePrep = prefix.slice(0, prep.index).replace(NON_OBJECT_PHRASES_RE, ' ').trim();
  if (!beforePrep) return false;
  return beforePrep.split(/[\s,:]+/u).some((token) => token.length > 0 && !NON_OBJECT_WORDS.has(token));
}

/** The thing being redone: a leading code ref, else the first noun or the last one of an English noun run. */
function findHeadObject(text: string): HeadMatch | undefined {
  if (!text.trim()) return undefined;
  // Paths are blanked so "src/app.ts" is not read as an app.
  const prose = blankCodeRefs(text);
  if (prose !== text && LEADING_REF_RE.test(prose)) return { kind: 'unit', lead: '' };
  const found: FoundObject[] = [];
  for (const { kind, english, re } of NOUN_MATCHERS) {
    for (const m of prose.matchAll(re)) {
      found.push({ kind, start: m.index, end: m.index + m[0].length, english });
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  let head = found[0];
  if (head && isContainerNoun(prose, head.start)) head = undefined;
  if (!head) return prose === text ? undefined : { kind: 'unit', lead: '' };
  const runStart = head.start;
  for (const next of found.slice(1)) {
    if (head.english && next.english && next.start >= head.end && NOUN_GAP_RE.test(prose.slice(head.end, next.start))) {
      head = next;
    }
  }
  return { kind: head.kind, lead: prose.slice(0, runStart) };
}

interface Clause {
  weight?: RewriteWeight;
  /** What this clause is about, for a following clause that names nothing. */
  object?: ObjectKind;
  hasOwnObject?: boolean;
  redo: boolean;
  negated: boolean;
}

interface VerbHit {
  text: string;
  index: number;
  isPort: boolean;
}

function collectVerbs(clause: string, hasPortTarget: boolean): VerbHit[] {
  const hits: VerbHit[] = [];
  for (const m of clause.matchAll(REDO_GLOBAL_RE)) {
    hits.push({ text: m[0], index: m.index, isPort: false });
  }
  if (hasPortTarget) {
    // Both lists are in text order, so one pointer finds overlaps.
    const redoCount = hits.length;
    let i = 0;
    for (const m of clause.matchAll(PORT_VERB_GLOBAL_RE)) {
      while (i < redoCount && hits[i]!.index + hits[i]!.text.length <= m.index) i++;
      if (i >= redoCount || m.index + m[0].length <= hits[i]!.index) {
        hits.push({ text: m[0], index: m.index, isPort: true });
      }
    }
    hits.sort((x, y) => x.index - y.index);
  }
  return hits;
}

function readClause(clause: string, previous: Clause | undefined): Clause {
  const skipped: Clause = { redo: false, negated: false };
  const target = PORT_VERB_RE.test(clause) ? PORT_TARGET_RE.exec(clause) : null;
  const verbs = collectVerbs(clause, target !== null);
  if (verbs.length === 0) return { ...skipped, object: findHeadObject(clause)?.kind };

  // A sentence about an email does not make the next rewrite a text one, unless it was itself a rewrite.
  const inherited = previous && (previous.redo || previous.object !== 'text') ? previous.object : undefined;

  let best: Clause | undefined;
  let lastNegated: Clause | undefined;
  let prevEnd = 0;

  for (const verb of verbs) {
    const before = clause.slice(prevEnd, verb.index);
    const end = verb.index + verb.text.length;
    const after = textAfterVerb(clause, end);
    prevEnd = end;

    const beforeTail = before.slice(-120);
    if (DEF_BEFORE_RE.test(beforeTail) || DEF_AFTER_RE.test(after) || TEXT_ABOUT_RE.test(beforeTail)) continue;
    if (!verb.isPort && BUILD_ARTIFACT_RE.test(verb.text + after)) continue;

    const negated = NEGATED_RE.test(beforeTail) && !SUGGESTION_RE.test(beforeTail) && !MORE_THAN_RE.test(beforeTail);
    const asideMatch = ASIDE_RE.exec(after);
    const core = asideMatch ? after.slice(0, asideMatch.index) : after;
    const coreBeforeTarget = core.split(PORT_TARGET_RE)[0]!;
    // Prefer what follows the verb; "module thanh toán cần viết lại" names it first.
    const afterObj = findHeadObject(coreBeforeTarget);
    const beforeObj = afterObj ? undefined : findHeadObject(before);
    const object = afterObj?.kind ?? beforeObj?.kind ?? inherited;
    const result: Clause = {
      object,
      hasOwnObject: afterObj !== undefined || beforeObj !== undefined,
      redo: true,
      negated,
    };

    if (negated) {
      lastNegated = result;
      continue;
    }

    const span = before + verb.text + core;
    // "…, so it is easy to port to python" states a goal. A port verb keeps its own target.
    const newTarget = target === null ? null : PORT_TARGET_RE.exec(verb.isPort ? after : span);
    const whole = WHOLE_RE.test(span) || ALL_AFTER_VERB_RE.test(core) || ALL_SCOPE_RES.some((re) => re.test(span));
    let weight: RewriteWeight;
    if (object === 'text') {
      const directText =
        (afterObj !== undefined && DIRECT_TEXT_LEAD_RE.test(afterObj.lead)) ||
        (afterObj === undefined && beforeObj !== undefined && DIRECT_TEXT_LEAD_RE.test(beforeObj.lead)) ||
        (afterObj === undefined && beforeObj === undefined && inherited === 'text');
      if (directText || /cho (?:hay|mượt|gọn|dễ hiểu|lịch sự)/u.test(after)) weight = 'text';
      else weight = whole ? 'high_unnamed' : 'unclear';
    } else if (object === 'unit') {
      weight = whole || newTarget ? 'medium' : 'low';
    } else if (object === 'system') {
      weight = 'high';
    } else if (object === 'part') {
      weight = whole || newTarget ? 'high' : 'medium';
    } else if (/cho (?:hay|mượt|gọn|dễ hiểu|lịch sự)/u.test(after)) {
      weight = 'text';
    } else {
      // Nothing named: only a change of framework or stack is clearly large.
      const newStack = newTarget !== null && FRAMEWORK_WORD_RE.test(newTarget[0]);
      weight = whole || newStack ? 'high_unnamed' : 'unclear';
    }

    if (!best || pickHeavier(best.weight, weight) !== best.weight) {
      best = { ...result, weight };
    }
    if (asideMatch) break;
  }

  return best ?? lastNegated ?? skipped;
}

export function detectRewriteWeight(lower: string): RewriteWeight | undefined {
  // Before splitting: normalize curly apostrophes and neutralize noun phrases that can span a separator.
  const text = lower
    .replace(/[’‘]/gu, "'")
    .replace(REDO_NOUN_RE, 'undo')
    .replace(REWRITE_NOUN_RE, 'regex')
    .replace(REBUILD_AND_RUN_RE, 'build');
  // Even entries are clauses, odd ones the separators between them.
  const parts = text.split(CLAUSE_SPLIT_RE);
  const clauses: { text: string; separator: string }[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const text = parts[i]!;
    const separator = parts[i - 1] ?? '';
    const last = clauses.at(-1);
    if (last && LINKING_RE.test(separator) && SCOPE_ONLY_RE.test(text)) last.text += ` ${text.trim()}`;
    else clauses.push({ text, separator });
  }

  let heaviest: RewriteWeight | undefined;
  let previous: Clause | undefined;
  for (const { text, separator } of clauses) {
    if (!text.trim()) {
      if (!INHERIT_RE.test(separator)) previous = undefined;
      else if (previous?.negated && !NEGATION_CARRY_RE.test(separator)) previous = { ...previous, negated: false };
      continue;
    }
    const read = readClause(text, INHERIT_RE.test(separator) ? previous : undefined);
    // "đừng refactor và/hoặc viết lại": the refusal covers both verbs.
    if (previous?.negated && !previous.hasOwnObject && NEGATION_CARRY_RE.test(separator)) {
      read.negated = true;
      delete read.weight;
    }
    previous = read;
    heaviest = pickHeavier(heaviest, read.weight);
  }
  return heaviest;
}
