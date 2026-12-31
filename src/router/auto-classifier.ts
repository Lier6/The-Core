import type { TierName } from '../config/index.ts';
import { detectRewriteWeight } from './rewrite-intent.ts';

export type AutoRouteDimensionKey =
  | 'reasoningMarkers'
  | 'codePresence'
  | 'multiStepPatterns'
  | 'scopeBreadth'
  | 'technicalTerms'
  | 'tokenCount'
  | 'agenticTask'
  | 'constraintCount'
  | 'questionComplexity'
  | 'domainSpecificity'
  | 'imperativeVerbs'
  | 'outputFormat'
  | 'referenceComplexity'
  | 'negationComplexity'
  | 'creativeMarkers'
  | 'simpleIndicators';

export type AutoRouteTaskKind =
  | 'simple_qa'
  | 'code_edit'
  | 'code_agent'
  | 'reasoning_arch';

export type AutoRouteLoadLevel = 'NHE' | 'VUA' | 'NANG';

export type AutoRouteCategory =
  | 'quick_lookup'
  | 'ops_diagnostic'
  | 'targeted_edit'
  | 'feature_impl'
  | 'review_audit'
  | 'architecture_orchestration';

export type WorkloadRole =
  | 'system_architect'
  | 'deep_architect'
  | 'deep_audit'
  | 'agentic_coding'
  | 'ops_diagnostic'
  | 'targeted_edit'
  | 'fast_triage';

export const WORKLOAD_ROLE_CAPABILITIES: Readonly<Record<WorkloadRole, readonly string[]>> = {
  system_architect: ['system_architecture', 'deep_reasoning', 'architecture', 'reasoning'],
  deep_audit: ['audit', 'verification', 'deep_reasoning', 'reasoning'],
  deep_architect: ['architecture', 'agentic_coding', 'reasoning', 'code'],
  agentic_coding: ['orchestrator', 'agentic_coding', 'code'],
  ops_diagnostic: ['ops', 'code'],
  targeted_edit: ['code'],
  fast_triage: ['fast'],
};

export interface ClassifyPromptOptions {
  minTier?: TierName;
  escalateAmbiguousTo?: TierName;
}

export interface AutoRouteClassification {
  recommendedTier: TierName;
  loadLevel: AutoRouteLoadLevel;
  category: AutoRouteCategory;
  workloadRole: WorkloadRole;
  preferredCapabilities: string[];
  confidence: number;
  ambiguous: boolean;
  score: number;
  taskKind: AutoRouteTaskKind;
  dimensions: Record<AutoRouteDimensionKey, number>;
  signals: string[];
  reason: string;
}

const DIMENSION_WEIGHTS: Record<AutoRouteDimensionKey, number> = {
  reasoningMarkers: 0.17,
  codePresence: 0.14,
  multiStepPatterns: 0.11,
  scopeBreadth: 0.10,
  technicalTerms: 0.09,
  tokenCount: 0.07,
  agenticTask: 0.07,
  constraintCount: 0.05,
  questionComplexity: 0.04,
  domainSpecificity: 0.05,
  imperativeVerbs: 0.04,
  outputFormat: 0.02,
  referenceComplexity: 0.03,
  negationComplexity: 0.02,
  creativeMarkers: 0.02,
  simpleIndicators: -0.14,
};

const TIER_THRESHOLDS = {
  fastMax: 0.16,
  lowMax: 0.34,
  mediumMax: 0.56,
} as const;

const OPTIMIZE_RE = /tối ưu|\btoi uu\b|ưu h(?:óa|oá)|\buu hoa\b|\boptimi[sz]e\b/iu;

const REASONING_PATTERNS: readonly RegExp[] = [
  /\bprove\b/i,
  /\btheorem\b/i,
  /\barchitecture\b/i,
  /\barchitectural\b/i,
  /\btrade-?offs?\b/i,
  /\bdesign\b/i,
  /\broot cause\b/i,
  /\baudit\b/i,
  /\bsecurity\b/i,
  /\bmigration\b/i,
  /\bdistributed\b/i,
  /\bconcurrency\b/i,
  /\brace condition\b/i,
  /\bdeadlock\b/i,
  /\bmemory leak\b/i,
  /\bbottleneck\b/i,
  /\bidempoten(?:t|cy)\b/i,
  /\bbackward[- ]compatible\b/i,
  /\bfail-closed\b/i,
  /\borchestrat(?:e|or|ion)\b/i,
  /\bload[- ]tier(?:ing)?\b/i,
  /\btask decomposition\b/i,
  /\bmodel routing\b/i,
  /\bmodel selection\b/i,
  /kiến trúc|\bkien truc\b/i,
  /thiết kế|\bthiet ke\b/i,
  /bảo mật|\bbao mat\b/i,
  /phân tích sâu|\bphan tich sau\b/i,
  /tái cấu trúc|\btai cau truc\b/i,
  /đánh đổi|\bdanh doi\b/i,
  /nguyên nhân gốc|\bnguyen nhan goc\b/i,
  /chốt quyết định|\bchot quyet dinh\b/i,
  /phân bậc tải|\bphan bac tai\b/i,
  /chia bậc tải|\bchia bac tai\b/i,
  /phân tầng|\bphan tang\b/i,
  /chọn model|\bchon model\b/i,
  /điều phối|\bdieu phoi\b/i,
  /rà soát|\bra soat\b/i,
  /rà lại|\bra lai\b/i,
  /đối chiếu|\bdoi chieu\b/i,
  /tương thích ngược|\btuong thich nguoc\b/i,
  /xung đột|\bxung dot\b/i,
  /sai sót/i,
  /khắc phục|\bkhac phuc\b/i,
  /chẩn đoán|\bchan doan\b/i,
  /\bdiagnos(?:e|is)\b/i,
];

const CODE_PATTERNS: readonly RegExp[] = [
  /```/,
  /\bfunction\b/i,
  /\basync\b/i,
  /\bawait\b/i,
  /\bimport\b/i,
  /\bexport\b/i,
  /\bclass\b/i,
  /\binterface\b/i,
  /\bSELECT\s+/i,
  /\bCREATE\s+TABLE\b/i,
  /\bALTER\s+TABLE\b/i,
  /\bgit\s+[a-z-]+/i,
  /\bnpm\s+[a-z-]+/i,
  /\bnode\s+/i,
  /\bdocker\b/i,
  /\bsystemd\b/i,
  /\.(?:ts|js|mjs|cjs|py|sql|json|md|ya?ml|sh)\b/i,
];

const MULTI_STEP_PATTERNS: readonly RegExp[] = [
  /\bstep\s*\d+\b/i,
  /\bphase\s*\d+\b/i,
  /chặng\s*\d+|\bchang\s*\d+\b/i,
  /bước\s*\d+|\bbuoc\s*\d+\b/i,
  /\bfirst\b[\s\S]{0,120}\bthen\b/i,
  /sau đó|\bsau do\b/i,
  /tiếp theo|\btiep theo\b/i,
  /các bước|\bcac buoc\b/i,
  /từng bước|\btung buoc\b/i,
  /step[- ]by[- ]step/i,
  /lập kế hoạch|\blap ke hoach\b/i,
  /kế hoạch chi tiết|\bke hoach chi tiet\b/i,
  /\bdetailed\s+plan\b/i,
  /quy trình|\bquy trinh\b/i,
  /\bworkflow\b/i,
];

const SCOPE_BREADTH_PATTERNS: readonly RegExp[] = [
  /\bacross\s+(?:all\s+|multiple\s+|\d+\s+)?(?:repos?|repositories|projects?|modules?|packages?|services?|files?)\b/i,
  /\b(?:[2-9]|\d{2,})\s*(?:repos?|repositories|projects?|modules?|packages?|services?|files?|tệp|thư mục|dự án)\b/i,
  /\bmulti[- ](?:repo|project|module|agent|harness|cli|tier|model)\b/i,
  /\bend-to-end\b/i,
  /liên[- ]repo|\blien[- ]repo\b/i,
  /các\s+repo|\bcac\s+repo\b/i,
  /nhiều\s+(?:repo|file|tệp|module|dự án)|\bnhieu\s+(?:repo|file|module|du an)\b/i,
  /toàn\s+bộ\s+(?:repo|hệ thống|dự án|module)|\btoan\s+bo\s+(?:repo|he thong|du an|module)\b/i,
  /\bcore\s+(?:and|&|và|va)\s+assistant\b/i,
];

const TECHNICAL_PATTERNS: readonly RegExp[] = [
  /\bsqlite\b/i,
  /\bfts5\b/i,
  /\bwal\b/i,
  /\bwebsocket\b/i,
  /\boauth\b/i,
  /\bjwt\b/i,
  /\bcircuit[- ]breaker\b/i,
  /\bschema\b/i,
  /\bindex\b/i,
  /\bregex\b/i,
  /\bsymlink\b/i,
  /\bsandbox\b/i,
  /\bwebhook\b/i,
  /\bcron\b/i,
  /\bdaemon\b/i,
  /\brouter\b/i,
  /\brouting\b/i,
  /\bworktree\b/i,
  /\bharness\b/i,
  /\bsubagent\b/i,
  /\bfallback\b/i,
  /\bescalat(?:e|ion)\b/i,
  /\bdeploy\b/i,
  /\bpipeline\b/i,
  /\bapi\b/i,
  /\bdatabase\b/i,
  /\bbackend\b/i,
  /\bfrontend\b/i,
  /\bdiscord\b/i,
  /\bslash\b/i,
  /\bembed\b/i,
  /\bui\b/i,
  /\bux\b/i,
  /\bquota\b/i,
  /\busage\b/i,
  /\blimit\b/i,
  /\badapter\b/i,
  /\bqueue\b/i,
  /\bservice\b/i,
  /\bserver\b/i,
  /\bcli\b/i,
  /\bcommand\b/i,
  /\bendpoint\b/i,
  /\bconfig\b/i,
  /\bcooldown\b/i,
  /\bpreflight\b/i,
  /\btypecheck\b/i,
  /\btypescript\b/i,
];

const AGENTIC_PATTERNS: readonly RegExp[] = [
  /\bacross repos?\b/i,
  /liên[- ]repo|\blien[- ]repo\b/i,
  /\bend-to-end\b/i,
  /\bimplement\b/i,
  /triển khai|\btrien khai\b/i,
  /\brefactor\b/i,
  /\bdebug\b/i,
  /\bfix bug\b/i,
  /\bwrite tests?\b/i,
  /viết test|\bviet test\b/i,
  /\bverify\b/i,
  /kiểm chứng|\bkiem chung\b/i,
  /\bdeploy\b/i,
  /\bsync\b/i,
  /sửa lỗi|\bsua loi\b/i,
  /kiểm tra|\bkiem tra\b/i,
  /phân tích|\bphan tich\b/i,
  /khắc phục|\bkhac phuc\b/i,
  OPTIMIZE_RE,
  /tham khảo kỹ|\btham khao ky\b/i,
  /\baudit\b/i,
  /\breview\b/i,
  /\bfix\b/i,
  /\btest\b/i,
  /tính năng|\btinh nang\b/i,
  /chức năng|\bchuc nang\b/i,
  /(?:^|[\s(])\/(?:[a-z][a-z0-9_-]{0,24})?(?=[\s),.?!:]|$)/i,
];

const REVIEW_AUDIT_PATTERNS: readonly RegExp[] = [
  /\baudit\b/i,
  /\breview\b/i,
  /\binspect\b/i,
  /rà lại|\bra lai\b/i,
  /rà soát|\bra soat\b/i,
  /kiểm toán/i,
  /thẩm định/i,
  /đối chiếu|\bdoi chieu\b/i,
];

const OPS_DIAGNOSTIC_PATTERNS: readonly RegExp[] = [
  /\b(?:health[- ]?check|system[- ]?check|check\s+(?:the\s+)?(?:system|server|services?|logs?|disk|cpu|ram|memory|infra))\b/i,
  /\bcheck\s+(?:lại\s+|lai\s+)?(?:hệ\s+thống|he\s+thong|server|máy\s+chủ|may\s+chu|service|dịch\s+vụ|dich\s+vu|log|disk|ram|cpu|hạ\s+tầng|ha\s+tang)\b/iu,
  /kiểm\s+tra\s+(?:lại\s+)?(?:hệ\s+thống|server|máy\s+chủ|service|dịch\s+vụ|hạ\s+tầng|tình\s+trạng)|\bkiem\s+tra\s+(?:lai\s+)?(?:he\s+thong|server|may\s+chu|service|dich\s+vu|ha\s+tang|tinh\s+trang)\b/iu,
  /tình\s+trạng\s+(?:hệ\s+thống|server|máy\s+chủ|dịch\s+vụ)|\btinh\s+trang\s+(?:he\s+thong|server|may\s+chu|dich\s+vu)\b/iu,
  /(?:xem|đọc)\s+(?:lại\s+)?log\b|\b(?:xem|doc)\s+(?:lai\s+)?log\b/iu,
];

const SYSTEM_WIDE_PATTERNS: readonly RegExp[] = [
  /toàn\s+(?:bộ\s+)?hệ\s+thống/iu,
  /\btoan\s+(?:bo\s+)?he\s+thong\b/i,
  /\bsystem[- ]wide\b/i,
  /\bsite[- ]?wide\b/i,
  /\bmulti[- ](?:repo|project|service)\b/i,
  /\bdistributed\s+system\b/i,
  /\bcross[- ](?:repo|project|subsystem)\b/i,
  /\b(?:[2-9]|\d{2,})\s*(?:repos?|repositories|projects?|dự án)\b/iu,
  /nhiều\s+(?:repo|dự án|project)/iu,
];

const DEEP_AUDIT_SECURITY_PATTERNS: readonly RegExp[] = [
  /\b(?:security|vulnerabilit(?:y|ies)|race\s+condition|deadlock|memory\s+leak|cryptograph|prompt\s+injection|sql\s+injection|xss|csrf|adversarial)\b/i,
  /bảo\s+mật/iu,
  /\bbao\s+mat\b/i,
  /lỗ\s+hổng/iu,
  /\blo\s+hong\b/i,
  /kiểm\s+toán/iu,
  /thẩm\s+định/iu,
];

const TIER_ORDER: readonly TierName[] = ['fast', 'low', 'medium', 'high'];

function maxTier(a: TierName, b: TierName): TierName {
  return TIER_ORDER.indexOf(a) >= TIER_ORDER.indexOf(b) ? a : b;
}

/** Debug symptoms that need investigation, even when no file or tech term is named. */
const DEBUG_SYMPTOM_RE =
  /\b(?:crashes|crashed|crashing|hangs?|frozen|freezing)\b|\bfind out why\b|\bstack ?trace\b|\b(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|UnhandledPromiseRejection|AssertionError|Traceback|Segmentation fault|SIGSYS|SIGSEGV|OOM|ENOENT|EACCES|ECONNREFUSED|ETIMEDOUT|EADDRINUSE)\b|\bexit code\s+[1-9]\d*\b|\bHTTP\s*5\d\d\b|\b(?:doesn'?t|does not|not)\s+work(?:ing)?\b|\bthrows?\s+(?:an?\s+)?error\b|không\s+chạy(?:\s+được)?|\bkhong\s+chay(?:\s+duoc)?\b|chạy\s+không\s+ra|\bchay\s+khong\s+ra\b|không\s+hoạt\s+động|\bkhong\s+hoat\s+dong\b|không\s+phản\s+hồi|\bkhong\s+phan\s+hoi\b|bị\s+(?:crash|treo|lỗi|sập|văng|đơ|kẹt|lệch)|\bbi\s+(?:crash|treo|loi|sap|vang|do|ket|lech)\b|tìm nguyên nhân|\btim nguyen nhan\b|báo lỗi|\bbao loi\b|sửa\s+lỗi|\bsua\s+loi\b/iu;

const LOSS_VI = 'mất|x(?:óa|oá)|quên|reset|ghi đè|biến mất|tắt|thoát';
const LOSS_PLAIN = 'mat|xoa|quen|reset|ghi de|bien mat|tat|thoat';
/** Things that go away or happen on their own: a bug report that never says "lỗi". */
const UNEXPECTED_BEHAVIOR_RE = new RegExp(
  [
    '(?:có|bị|gặp|xảy ra)\\s+(?:cái\\s+)?(?:hiện|biện)\\s+tượng',
    '(?:đang|bị|gặp)\\s+(?:có\\s+)?tình trạng',
    `(?<!(?:không|khỏi|tránh|chưa|khi|nếu|lúc)\\s+)bị\\s+(?:tự\\s+(?:động\\s+)?)?(?:${LOSS_VI})`,
    `(?:đang|cứ|lại|toàn|hay)\\s+tự\\s+(?:động\\s+)?(?:${LOSS_VI})`,
    '(?:xong|lại)\\s+(?:[^\\s.,;]+\\s+){0,3}(?:là|thì)\\s+(?:bị\\s+)?(?:mất|quên|biến mất)',
    '(?:co|bi|gap|xay ra)\\s+(?:cai\\s+)?(?:hien|bien)\\s+tuong',
    '(?:dang|bi|gap)\\s+(?:co\\s+)?tinh trang',
    `(?<!(?:khong|khoi|tranh|chua|khi|neu|luc)\\s+)bi\\s+(?:tu\\s+(?:dong\\s+)?)?(?:${LOSS_PLAIN})`,
    `(?:dang|cu|lai|toan|hay)\\s+tu\\s+(?:dong\\s+)?(?:${LOSS_PLAIN})`,
    '(?:keeps?|kept)\\s+(?:deleting|losing|forgetting|resetting|disappearing)',
    '(?:gets?|got|getting)\\s+(?:lost|deleted|wiped|reset|overwritten)',
    'disappear(?:s|ed|ing)',
  ].map((p) => `(?<![\\p{L}\\p{N}_])(?:${p})(?![\\p{L}\\p{N}_])`).join('|'),
  'iu',
);

/** Slowness needs investigation just like a crash does. */
const PERF_SYMPTOM_RE =
  /(?:load|tải|chạy|web|app|trang|query|truy vấn|bot|server|máy|phản hồi)[^.\n]{0,40}(?<![\p{L}\p{N}_])(?:chậm|lag|giật)(?![\p{L}\p{N}_])|\b(?:load|chay|web|app|trang|query|bot|server|may)\b[^.\n]{0,40}\b(?:cham|lag|giat)\b|\b(?:is|are|runs?|loads?|loading|too|very|so)\s+(?:\w+\s+)?slow(?:ly)?\b/iu;

/** Building something new for users: more than a one-spot edit. */
const FEATURE_REQUEST_RE =
  /(?<![\p{L}\p{N}_])(?:thêm|làm|tạo|xây|viết)\s+(?:(?:cho|mình|giúp|một|1|cái|các|mấy|lại|luôn)\s+){0,3}(?:tính năng|chức năng|nút|trang|màn hình|form|api|endpoint|lệnh|bot)(?![\p{L}\p{N}_])|\b(?:them|lam|tao|xay|viet)\s+(?:(?:cho|minh|giup|mot|1|cai|cac)\s+){0,3}(?:tinh nang|chuc nang|nut|trang|man hinh|form|api|endpoint|lenh|bot)\b|\b(?:add|build|create|implement)\s+(?:(?:a|an|the|new|some)\s+){0,2}(?:\w+\s+){0,2}(?:feature|button|page|screen|form|endpoint|command|bot)s?\b/iu;

const GIT_OPS_RE = /\b(?:commit|push|merge|rebase|(?:re-?)?deploy|pull request|tạo pr|tao pr)\b/iu;
const VISUAL_TWEAK_RE = /(?<![\p{L}\p{N}_])đổi\s+(?:màu|chữ|font|icon|logo|cỡ|tiêu đề|nội dung)|\bdoi\s+(?:mau|chu|font|icon|logo|co|tieu de|noi dung)\b|\bchange\s+(?:the\s+)?(?:\w+\s+){0,2}(?:colou?r|font|icon|logo|text|title|label)\b/iu;
/** "tell me more" is a question, not an edit. */
const ASK_MORE_RE = /(?:biết|nói|hỏi|kể|giải thích|tìm hiểu)\s+thêm/giu;

/** Small code requests (rename, write a function) that should not stay on fast. */
const SMALL_CODE_REQUEST_RE =
  /\brename\b|đổi tên (?:biến|hàm|file|class)|\bdoi ten (?:bien|ham|file|class)\b|\bwrite\s+(?:a\s+|an\s+)?(?:\w+\s+)?(?:function|script|class)\b|viết (?:hàm|script)|\bviet (?:ham|script)\b|viết\s+(?:(?:giúp|giùm|cho\s+(?:mình|tôi))\s+)?(?:đoạn\s+)?(?:hàm|script|code|regex|query|sql|test|class)|\bviet\s+(?:(?:giup|gium)\s+)?(?:doan\s+)?(?:ham|script|code|regex|query|sql|test|class)\b|(?:tách|gộp|chuyển)\s+(?:hàm|file|tệp|module|class|đoạn\s+code)|\b(?:tach|gop|chuyen)\s+(?:ham|file|module|class)\b|\b(?:extract|convert|inline|split)\s+(?:(?:this|the|a|an)\s+)?(?:function|method|helper|file|script|class|module|component)\b|\b(?:fix|clean\s+up|simplify|refactor|optimi[sz]e)\s+(?:this|the|that|my)\s+\w+|tối\s+ưu|\btoi\s+uu\b|ưu\s+h(?:óa|oá)|\buu\s+hoa\b|chỉnh\s+lại|\bchinh\s+lai\b|sửa\s+(?:lại|giúp|giùm|chỗ)|\bsua\s+(?:lai|giup|gium|cho)\b/iu;

const SYSTEM_MUTATION_RE =
  /\b(?:implement|refactor|optimize|add|update|fix|upgrade|create|build|migrate|patch)\b|triển khai|\btrien khai\b|tái cấu trúc|\btai cau truc\b|tối ưu|\btoi uu\b|ưu h(?:óa|oá)|\buu hoa\b|cập nhật|\bcap nhat\b|nâng cấp|\bnang cap\b|sửa lỗi|\bsua loi\b/iu;

/** Asking to look something up: one clue is all such a request has, and it is still clearly light. */
const READ_ONLY_GIT_RE = /^git (?:status|log|diff|show|blame|rev-parse)\b[^;&|\n]{0,60}$/u;
const LOOKUP_QUESTION_RE =
  /^(?:where|which|what|who|when)\b.*\?$|(?:ở đâu|\bo dau|là (?:file|cái) nào|\bla (?:file|cai) nao|bao nhiêu|\bbao nhieu)\s*\??$/u;
const LOOKUP_MAX_CHARS = 80;

const IMAGE_ATTACHMENT_RE = /hình ảnh đính kèm|ảnh đính kèm|\[attached images?\]|attached image/i;

/** "Design is finished" mentions are context for an export step, not a new design request. */
const DESIGN_DONE_RE =
  /(?:thiết kế|thiet ke|dựng|dung|vẽ) (?:xong|rồi)|(?:đã|da) (?:thiết kế|thiet ke|dựng|vẽ)(?: xong)?|(?:finished|done) designing|design(?:ed)? (?:is )?(?:done|finished)/giu;

const EXPORT_FILE_RE =
  /(?:xuất|\bxuat\b)(?:\s+(?:toàn bộ|toan bo|tất cả|tat ca|lại|lai|hết|het|các|cac|ra|phần|phan))*\s+(?:file|tệp|stl|step|3mf)(?![\p{L}\p{N}_])|\bexport\s+(?:(?:all|the|to|these|those|every)\s+)*(?:stl|step|3mf|files?)\b/iu;

/** Anything that asks for more than running an export keeps the normal scoring. */
const BEYOND_EXPORT_RE =
  /thêm|\bthem\b|sửa|\bsua\b|tạo|\btao\b|viết|\bviet\b|lỗi|\bloi\b|\bsai\b|tính năng|\btinh nang\b|chức năng|\bchuc nang\b|tại sao|\btai sao\b|thiết kế|\bthiet ke\b|dựng|vẽ|phân tích|\bphan tich\b|kiểm tra|\bkiem tra\b|\b(?:add|fix|bug|error|create|write|implement|update|refactor|design|audit|review|why|feature)\b/iu;

const EXPORT_ONLY_MAX_CHARS = 200;

const DESIGN_VERB = '(?:thiết kế|thiet ke|dựng|vẽ|làm|tạo|sửa|chỉnh|\\bdesign\\b|\\bmodel\\b)';
const DESIGN_3D_NOUN = '(?<![\\p{L}\\p{N}_./-])(?:3d|cad|stl|3mf)(?![\\p{L}\\p{N}_])';
const DESIGN_3D_RE = new RegExp(
  `${DESIGN_VERB}[^.\\n]{0,60}${DESIGN_3D_NOUN}|${DESIGN_3D_NOUN}[^.\\n]{0,40}(?:thiết kế|thiet ke|\\bdesign\\b)`,
  'iu',
);

const CONSTRAINT_PATTERNS: readonly RegExp[] = [
  /\bmust\b/i,
  /\bnever\b/i,
  /\bat least\b/i,
  /\bat most\b/i,
  /\b(?:zero|0)-dep(?:endency|endencies)?\b/i,
  /bắt buộc|\bbat buoc\b/i,
  /không được|\bkhong duoc\b/i,
  /tuyệt đối|\btuyet doi\b/i,
  /tối đa|\btoi da\b/i,
  /tối thiểu|\btoi thieu\b/i,
  /\bfail-closed\b/i,
];

const QUESTION_COMPLEXITY_PATTERNS: readonly RegExp[] = [
  /\bcompare\b/i,
  /so sánh|\bso sanh\b/i,
  /\bvs\.?\b/i,
  /tại sao|\btai sao\b/i,
  /như thế nào|\bnhu the nao\b/i,
  /\bpros and cons\b/i,
  /ưu nhược điểm|\buu nhuoc diem\b/i,
];

const DOMAIN_SPECIFIC_PATTERNS: readonly RegExp[] = [
  /\bcryptograph(?:y|ic)\b/i,
  /\bprompt injection\b/i,
  /\bxss\b/i,
  /\bcsrf\b/i,
  /\bsql injection\b/i,
  /\bapparmor\b/i,
  /\brbac\b/i,
  /\bcopyleft\b/i,
  /\bgpl\b/i,
  /\bbm25\b/i,
  /\bndjson\b/i,
  /\bjson-rpc\b/i,
];

const IMPERATIVE_PATTERNS: readonly RegExp[] = [
  /\bcreate\b/i,
  /\bbuild\b/i,
  /\bupdate\b/i,
  /\bmigrate\b/i,
  /\badd\b/i,
  /\bremove\b/i,
  /\bpatch\b/i,
  /\bupgrade\b/i,
  /(?<!sáng\s)(?<![\p{L}\p{N}_])tạo(?![\p{L}\p{N}_])/iu,
  /(?<!xem\s)(?<![\p{L}\p{N}_])thêm(?![\p{L}\p{N}_])|(?:^|[.,;:\n][ \t]*)them\s+(?:lenh|tinh nang|chuc nang|file|tep|muc|test|mo ta|description|flag|option|cot|bang|cau hinh|setting)\b/iu,
  /(?<![\p{L}\p{N}_])sửa(?![\p{L}\p{N}_])|\bsua\b/iu,
  /(?<![\p{L}\p{N}_])(?:xóa|xoá)(?![\p{L}\p{N}_])|\bxoa\b/iu,
  /cập nhật|\bcap nhat\b/i,
  /nâng cấp|\bnang cap\b/i,
  /chuyển đổi|\bchuyen doi\b/i,
  /tích hợp|\btich hop\b/i,
  OPTIMIZE_RE,
];

const OUTPUT_FORMAT_PATTERNS: readonly RegExp[] = [
  /\bjson\b/i,
  /\bya?ml\b/i,
  /\btable\b/i,
  /(?<![\p{L}\p{N}_])bảng(?![\p{L}\p{N}_])/iu,
  /\bmarkdown\b/i,
  /\bdiff\b/i,
  /\bschema\b/i,
  /\bchecklist\b/i,
  /\bcsv\b/i,
];

const NEGATION_PATTERNS: readonly RegExp[] = [
  /\bexcept\b/i,
  /\bwithout\b/i,
  /\binstead of\b/i,
  /\bdo not\b/i,
  /\bdon't\b/i,
  /trừ khi|\btru khi\b/i,
  /không dùng|\bkhong dung\b/i,
  /thay vì|\bthay vi\b/i,
  /loại bỏ|\bloai bo\b/i,
  /tránh|\btranh\b/i,
];

const CREATIVE_PATTERNS: readonly RegExp[] = [
  /\bdraft\b/i,
  /\bpropose\b/i,
  /\bbrainstorm\b/i,
  /\broadmap\b/i,
  /lộ trình|\blo trinh\b/i,
  /đề xuất|\bde xuat\b/i,
  /viết tài liệu|\bviet tai lieu\b/i,
  /\bspec\b/i,
  /kế hoạch|\bke hoach\b/i,
  /\bplan\b/i,
];

const SIMPLE_PATTERNS: readonly RegExp[] = [
  /\bhello\b/i,
  /\bhi\b/i,
  /(?<![\p{L}\p{N}_])chào(?![\p{L}\p{N}_])/iu,
  /xin chào|\bxin chao\b/i,
  /^ok\b/i,
  /\bthanks?\b/i,
  /cảm ơn|\bcam on\b/i,
  /\bstatus\b/i,
  /tóm tắt ngắn|\btom tat ngan\b/i,
  /\bfix typo\b/i,
  /sửa lỗi chính tả|\bsua loi chinh ta\b/i,
  /\bwhat is\b/i,
  /là gì|\bla gi\b/i,
  /\bcheck git\b/i,
  /\bping\b/i,
  /dịch\s+(?:câu|đoạn|từ|chữ|này)|(?<![\p{L}\p{N}_])dịch\s+[^.\n]{0,60}sang\s+tiếng|\btranslate\b/iu,
  /nghĩa\s+là\s+gì|\bnghia\s+la\s+gi\b/iu,
  /giải\s+thích\s+ngắn|\bgiai\s+thich\s+ngan\b/iu,
];

const TYPO_ONLY_RE = /\bfix typo\b|sửa lỗi chính tả|\bsua loi chinh ta\b/i;
const PATH_REF_RE = /(?:^|[\s"'`(])(?:src|tests|bin|config|data|deploy)\/[\w./-]+/gi;
const BACKTICK_ID_RE = /`[^`\n]{1,64}`/g;
const NUMBERED_LIST_LINE_RE = /^[ \t]*\d+[.)][ \t]+\S/gm;
const BULLET_LIST_LINE_RE = /^[ \t]*[-*][ \t]+\S/gm;

const ACTION_CLAUSE_VERB_RE =
  /\b(?:audit|review|implement|refactor|optimize|add|update|fix|upgrade|create|build|migrate|design|verify|test)\b|rà lại|\bra lai\b|rà soát|\bra soat\b|tối ưu|\btoi uu\b|ưu h(?:óa|oá)|\buu hoa\b|triển khai|\btrien khai\b|cập nhật|\bcap nhat\b|nâng cấp|\bnang cap\b|thiết kế|\bthiet ke\b|tham khảo|\btham khao\b|sửa lỗi|\bsua loi\b/i;

function countPatternHits(text: string, patterns: readonly RegExp[]): number {
  let count = 0;
  for (const re of patterns) {
    if (re.test(text)) count++;
  }
  return count;
}

function countActionClauses(text: string): number {
  const segments = text
    .split(/[\n;]+|,\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 8);
  let actionSegments = 0;
  for (const seg of segments) {
    if (ACTION_CLAUSE_VERB_RE.test(seg)) {
      actionSegments++;
    }
  }
  return actionSegments;
}

function ratioScore(hits: number, fullAt: number): number {
  if (hits <= 0) return 0;
  return Math.min(1, Number((hits / fullAt).toFixed(4)));
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function scoreTokenCount(charLen: number): number {
  const approxTokens = Math.ceil(charLen / 4);
  if (approxTokens < 25) return 0;
  if (approxTokens <= 80) return 0.25;
  if (approxTokens <= 250) return 0.55;
  if (approxTokens <= 700) return 0.8;
  return 1;
}

function tierToLoadLevel(tier: TierName): AutoRouteLoadLevel {
  if (tier === 'high') return 'NANG';
  if (tier === 'medium') return 'VUA';
  return 'NHE';
}

const STRONG_FLOOR_RULES = new Set([
  'rule:export_only',
  'floor:design_3d',
  'floor:cross_repo_arch',
  'floor:rewrite_high',
]);

const MEDIUM_FLOOR_RULES = new Set([
  'floor:code_implementation',
  'floor:detailed_plan',
  'floor:rewrite_medium',
]);

function computeConfidenceAndAmbiguity(params: {
  score: number;
  tier: TierName;
  floorRule?: string;
  simpleCapped: boolean;
  evidenceDimCount: number;
  reasoningHitCount: number;
  simpleHitCount: number;
  isTypoOnly: boolean;
  isLookup: boolean;
  normalizedLength: number;
}): { confidence: number; ambiguous: boolean; extraSignal?: string } {
  const {
    score,
    tier,
    floorRule,
    simpleCapped,
    evidenceDimCount,
    reasoningHitCount,
    simpleHitCount,
    isTypoOnly,
    isLookup,
    normalizedLength,
  } = params;

  if (floorRule === 'floor:long_unclassified') {
    return { confidence: 0.45, ambiguous: true };
  }
  if (floorRule === 'rule:rewrite_unnamed') {
    return { confidence: 0.55, ambiguous: true, extraSignal: 'low_signal:no_object' };
  }

  if (floorRule !== undefined) {
    if (
      STRONG_FLOOR_RULES.has(floorRule) ||
      (floorRule === 'floor:reasoning_markers' && reasoningHitCount >= 2)
    ) {
      return {
        confidence: round(clamp(0.86 + Math.min(evidenceDimCount, 4) * 0.02, 0.86, 0.94), 3),
        ambiguous: false,
      };
    }
    if (
      MEDIUM_FLOOR_RULES.has(floorRule) ||
      (floorRule === 'floor:reasoning_markers' && reasoningHitCount === 1)
    ) {
      return {
        confidence: round(clamp(0.76 + Math.min(evidenceDimCount, 4) * 0.03, 0.76, 0.88), 3),
        ambiguous: false,
      };
    }
    return {
      confidence: round(clamp(0.7 + Math.min(evidenceDimCount, 3) * 0.04, 0.7, 0.82), 3),
      ambiguous: false,
    };
  }

  if (simpleCapped || (tier === 'fast' && (simpleHitCount > 0 || isTypoOnly) && evidenceDimCount === 0)) {
    return {
      confidence: simpleCapped ? 0.9 : 0.84,
      ambiguous: false,
    };
  }

  if (evidenceDimCount === 0) {
    return {
      confidence: normalizedLength <= 60 ? 0.42 : 0.35,
      ambiguous: true,
      extraSignal: 'low_signal:no_matches',
    };
  }

  // One weak clue and nothing that marks the task as light: do not sound sure about fast.
  if (tier === 'fast' && evidenceDimCount === 1 && simpleHitCount === 0 && !isTypoOnly && !isLookup) {
    return { confidence: 0.5, ambiguous: true, extraSignal: 'low_signal:weak_evidence' };
  }

  let minDistance: number;
  if (tier === 'fast') {
    minDistance = TIER_THRESHOLDS.fastMax - score;
  } else if (tier === 'low') {
    minDistance = Math.min(score - TIER_THRESHOLDS.fastMax, TIER_THRESHOLDS.lowMax - score);
  } else if (tier === 'medium') {
    minDistance = Math.min(score - TIER_THRESHOLDS.lowMax, TIER_THRESHOLDS.mediumMax - score);
  } else {
    minDistance = score - TIER_THRESHOLDS.mediumMax;
  }
  const raw = round(0.52 + clamp(minDistance / 0.18, 0, 1) * 0.38, 3);
  const conf = evidenceDimCount === 1 ? Math.min(raw, 0.76) : raw;
  if (minDistance < 0.03) {
    return {
      confidence: Math.min(conf, 0.58),
      ambiguous: true,
      extraSignal: 'low_signal:near_boundary',
    };
  }
  return {
    confidence: conf,
    ambiguous: conf < 0.6,
  };
}

/**
 * Pure offline 16-dimension heuristic classifier (multi-signal routing,
 * zero dependencies, EN + accented/unaccented VI).
 * Security invariant: never echoes raw prompt text inside signals or reason.
 */
export function classifyPromptForTier(
  prompt: string,
  opts?: ClassifyPromptOptions,
): AutoRouteClassification {
  // macOS/iOS can send decomposed (NFD) Vietnamese; every pattern below is NFC.
  const normalized = prompt.normalize('NFC').replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
  const lower = normalized.toLowerCase();

  const reasoningHitCount = countPatternHits(lower, REASONING_PATTERNS);
  const codeHitCount = countPatternHits(normalized, CODE_PATTERNS);
  const multiStepHitCount = countPatternHits(lower, MULTI_STEP_PATTERNS);
  const numberedLineCount = (normalized.match(NUMBERED_LIST_LINE_RE) ?? []).length;
  const bulletLineCount = (normalized.match(BULLET_LIST_LINE_RE) ?? []).length;
  const actionClauseCount = countActionClauses(lower);
  const effectiveMultiStepHits =
    multiStepHitCount +
    (numberedLineCount >= 2 ? 2 : 0) +
    (bulletLineCount >= 3 ? 1 : 0) +
    (actionClauseCount >= 3 ? 2 : actionClauseCount === 2 ? 1 : 0);

  const pathRefCount = (normalized.match(PATH_REF_RE) ?? []).length;
  const backtickCount = (normalized.match(BACKTICK_ID_RE) ?? []).length;
  const refHits = pathRefCount + backtickCount;

  const rawScopeHits = countPatternHits(lower, SCOPE_BREADTH_PATTERNS);
  const effectiveScopeHits =
    rawScopeHits + (pathRefCount >= 3 ? 2 : pathRefCount === 2 ? 1 : 0) + (actionClauseCount >= 4 ? 1 : 0);

  const technicalHitCount = countPatternHits(lower, TECHNICAL_PATTERNS);
  const opsDiagnosticHitCount = countPatternHits(lower, OPS_DIAGNOSTIC_PATTERNS);
  const effectiveTechnicalHits = technicalHitCount + opsDiagnosticHitCount;
  const agenticHitCount = countPatternHits(lower, AGENTIC_PATTERNS);
  const reviewAuditHitCount = countPatternHits(lower, REVIEW_AUDIT_PATTERNS);
  const constraintHitCount = countPatternHits(lower, CONSTRAINT_PATTERNS);
  const questionMarkCount = (normalized.match(/\?/g) ?? []).length;
  const questionHitCount =
    countPatternHits(lower, QUESTION_COMPLEXITY_PATTERNS) + (questionMarkCount >= 2 ? 1 : 0);
  const domainHitCount = countPatternHits(lower, DOMAIN_SPECIFIC_PATTERNS);
  const isTypoOnly =
    TYPO_ONLY_RE.test(lower) &&
    reasoningHitCount === 0 &&
    codeHitCount === 0 &&
    effectiveScopeHits === 0;
  const imperativeHitCount = isTypoOnly ? 0 : countPatternHits(lower, IMPERATIVE_PATTERNS);
  const outputFormatHitCount = countPatternHits(lower, OUTPUT_FORMAT_PATTERNS);
  const negationHitCount = countPatternHits(lower, NEGATION_PATTERNS);
  const creativeHitCount = countPatternHits(lower, CREATIVE_PATTERNS);
  const simpleHitCount = countPatternHits(lower, SIMPLE_PATTERNS);

  const dimensions: Record<AutoRouteDimensionKey, number> = {
    reasoningMarkers: ratioScore(reasoningHitCount, 2),
    codePresence: ratioScore(codeHitCount, 2),
    multiStepPatterns: ratioScore(effectiveMultiStepHits, 2),
    scopeBreadth: ratioScore(effectiveScopeHits, 2),
    technicalTerms: ratioScore(effectiveTechnicalHits, 3),
    tokenCount: scoreTokenCount(normalized.length),
    agenticTask: ratioScore(agenticHitCount, 2),
    constraintCount: ratioScore(constraintHitCount, 2),
    questionComplexity: ratioScore(questionHitCount, 2),
    domainSpecificity: ratioScore(domainHitCount, 2),
    imperativeVerbs: ratioScore(imperativeHitCount, 2),
    outputFormat: ratioScore(outputFormatHitCount, 2),
    referenceComplexity: refHits >= 4 ? 1 : refHits >= 2 ? 0.6 : refHits === 1 ? 0.25 : 0,
    negationComplexity: ratioScore(negationHitCount, 2),
    creativeMarkers: ratioScore(creativeHitCount, 2),
    simpleIndicators:
      codeHitCount === 0 &&
      agenticHitCount === 0 &&
      reasoningHitCount === 0 &&
      effectiveTechnicalHits === 0 &&
      effectiveMultiStepHits === 0 &&
      effectiveScopeHits === 0
        ? ratioScore(simpleHitCount, 1)
        : 0,
  };

  let weightedSum = 0;
  const signals: string[] = [];
  for (const key of Object.keys(DIMENSION_WEIGHTS) as AutoRouteDimensionKey[]) {
    const dimScore = dimensions[key];
    weightedSum += dimScore * DIMENSION_WEIGHTS[key];
    if (dimScore > 0) {
      signals.push(`${key}:${round(dimScore, 2)}`);
    }
  }

  const score = round(clamp(weightedSum, 0, 1), 4);

  let recommendedTier: TierName;
  if (score < TIER_THRESHOLDS.fastMax) {
    recommendedTier = 'fast';
  } else if (score < TIER_THRESHOLDS.lowMax) {
    recommendedTier = 'low';
  } else if (score < TIER_THRESHOLDS.mediumMax) {
    recommendedTier = 'medium';
  } else {
    recommendedTier = 'high';
  }

  let floorRule: string | undefined;
  if (
    reasoningHitCount >= 2 ||
    (reasoningHitCount >= 1 &&
      (dimensions.agenticTask >= 0.5 ||
        dimensions.domainSpecificity >= 0.5 ||
        dimensions.multiStepPatterns >= 0.5 ||
        dimensions.scopeBreadth >= 0.5))
  ) {
    recommendedTier = 'high';
    floorRule = 'floor:reasoning_markers';
    signals.push(floorRule);
  } else if (
    dimensions.scopeBreadth >= 0.5 &&
    (agenticHitCount >= 2 || (effectiveMultiStepHits >= 2 && technicalHitCount >= 2))
  ) {
    recommendedTier = 'high';
    floorRule = 'floor:cross_repo_arch';
    signals.push(floorRule);
  } else if (
    (recommendedTier === 'fast' || recommendedTier === 'low') &&
    ((agenticHitCount >= 1 &&
      (codeHitCount >= 1 ||
        technicalHitCount >= 2 ||
        effectiveMultiStepHits >= 1 ||
        refHits >= 2 ||
        effectiveScopeHits >= 1)) ||
      (codeHitCount >= 2 && imperativeHitCount >= 1) ||
      (effectiveMultiStepHits >= 1 && (codeHitCount >= 1 || technicalHitCount >= 1)))
  ) {
    recommendedTier = 'medium';
    floorRule = 'floor:code_implementation';
    signals.push(floorRule);
  } else if (
    (recommendedTier === 'fast' || recommendedTier === 'low') &&
    !isTypoOnly &&
    (DEBUG_SYMPTOM_RE.test(lower) || PERF_SYMPTOM_RE.test(lower) || UNEXPECTED_BEHAVIOR_RE.test(lower))
  ) {
    recommendedTier = 'medium';
    floorRule = 'floor:debug_symptom';
    signals.push(floorRule);
  } else if (
    (recommendedTier === 'fast' || recommendedTier === 'low') &&
    effectiveMultiStepHits >= 2 &&
    (imperativeHitCount >= 1 || creativeHitCount >= 1)
  ) {
    recommendedTier = 'medium';
    floorRule = 'floor:detailed_plan';
    signals.push(floorRule);
  } else if (
    (recommendedTier === 'fast' || recommendedTier === 'low') &&
    FEATURE_REQUEST_RE.test(lower)
  ) {
    recommendedTier = 'medium';
    floorRule = 'floor:feature_request';
    signals.push(floorRule);
  } else if (
    (recommendedTier === 'fast' || recommendedTier === 'low') &&
    reasoningHitCount >= 1 &&
    questionHitCount >= 1
  ) {
    recommendedTier = 'medium';
    floorRule = 'floor:design_question';
    signals.push(floorRule);
  } else if (
    recommendedTier === 'fast' &&
    !isTypoOnly &&
    imperativeHitCount >= 1 &&
    (codeHitCount >= 1 || technicalHitCount >= 1 || refHits >= 1)
  ) {
    recommendedTier = 'low';
    floorRule = 'floor:targeted_edit';
    signals.push(floorRule);
  } else if (recommendedTier === 'fast' && !isTypoOnly && SMALL_CODE_REQUEST_RE.test(lower)) {
    recommendedTier = 'low';
    floorRule = 'floor:small_code_request';
    signals.push(floorRule);
  } else if (
    recommendedTier === 'fast' &&
    !isTypoOnly &&
    simpleHitCount === 0 &&
    (GIT_OPS_RE.test(lower) ||
      VISUAL_TWEAK_RE.test(lower) ||
      countPatternHits(lower.replace(ASK_MORE_RE, ' '), IMPERATIVE_PATTERNS) >= 1)
  ) {
    recommendedTier = 'low';
    floorRule = 'floor:plain_edit';
    signals.push(floorRule);
  } else if (recommendedTier === 'fast' && opsDiagnosticHitCount >= 1) {
    recommendedTier = 'low';
    floorRule = 'floor:ops_diagnostic';
    signals.push(floorRule);
  } else if (recommendedTier === 'fast' && IMAGE_ATTACHMENT_RE.test(lower)) {
    recommendedTier = 'low';
    floorRule = 'floor:image_attachment';
    signals.push(floorRule);
  }

  const evidenceDimCount = (Object.keys(dimensions) as AutoRouteDimensionKey[]).filter(
    (k) => k !== 'simpleIndicators' && k !== 'tokenCount' && dimensions[k] > 0,
  ).length;
  const nonEmptyLines = normalized.split('\n').filter((l) => l.trim().length > 0).length;

  if (
    recommendedTier === 'fast' &&
    floorRule === undefined &&
    evidenceDimCount === 0 &&
    simpleHitCount === 0 &&
    !isTypoOnly &&
    (normalized.length >= 140 || nonEmptyLines >= 3)
  ) {
    recommendedTier = 'low';
    floorRule = 'floor:long_unclassified';
    signals.push(floorRule);
  }

  let simpleCapped = false;
  if (
    floorRule === undefined &&
    normalized.length <= 45 &&
    dimensions.simpleIndicators > 0 &&
    reasoningHitCount === 0 &&
    dimensions.codePresence === 0 &&
    dimensions.scopeBreadth === 0
  ) {
    recommendedTier = 'fast';
    simpleCapped = true;
    signals.push('cap:short_simple');
  }

  // Explicit intents override the score: running an export is light work, 3D/CAD design is not.
  const withoutDoneDesign = lower.replace(DESIGN_DONE_RE, ' ');
  const isExportOnly =
    lower.length <= EXPORT_ONLY_MAX_CHARS &&
    EXPORT_FILE_RE.test(lower) &&
    !BEYOND_EXPORT_RE.test(withoutDoneDesign);
  const isDesign3d = !isExportOnly && DESIGN_3D_RE.test(withoutDoneDesign);
  if (isExportOnly) {
    recommendedTier = 'low';
    floorRule = 'rule:export_only';
    simpleCapped = false;
    signals.push(floorRule);
  } else if (isDesign3d) {
    recommendedTier = 'high';
    floorRule = 'floor:design_3d';
    simpleCapped = false;
    signals.push(floorRule);
  }

  // Redoing something is sized by its object, which keyword scoring cannot see.
  const rewrite = isDesign3d || isExportOnly ? undefined : detectRewriteWeight(lower);
  if (rewrite === 'high') {
    recommendedTier = 'high';
    floorRule = 'floor:rewrite_high';
    simpleCapped = false;
    signals.push(floorRule);
  } else if (rewrite === 'high_unnamed' && recommendedTier !== 'high') {
    recommendedTier = 'high';
    floorRule = 'rule:rewrite_unnamed';
    simpleCapped = false;
    signals.push(floorRule);
  } else if (rewrite === 'medium' || rewrite === 'low') {
    const lifted = maxTier(recommendedTier, rewrite);
    if (lifted !== recommendedTier) {
      recommendedTier = lifted;
      floorRule = rewrite === 'medium' ? 'floor:rewrite_medium' : 'floor:small_code_request';
      simpleCapped = false;
      signals.push(floorRule);
    }
  }

  let { confidence, ambiguous, extraSignal } = computeConfidenceAndAmbiguity({
    score,
    tier: recommendedTier,
    floorRule,
    simpleCapped,
    evidenceDimCount,
    reasoningHitCount,
    simpleHitCount,
    isTypoOnly,
    isLookup:
      normalized.length <= LOOKUP_MAX_CHARS &&
      imperativeHitCount === 0 &&
      (READ_ONLY_GIT_RE.test(lower) || LOOKUP_QUESTION_RE.test(lower)),
    normalizedLength: normalized.length,
  });
  // Rewording prose is a clear light task; a redo verb with nothing to redo is not.
  if (rewrite === 'text' && recommendedTier === 'fast') {
    [confidence, ambiguous, extraSignal] = [0.84, false, undefined];
  } else if (rewrite === 'unclear' && (recommendedTier === 'fast' || recommendedTier === 'low')) {
    [confidence, ambiguous] = [Math.min(confidence, 0.5), true];
    extraSignal ??= 'low_signal:no_object';
  }
  if (extraSignal) {
    signals.push(extraSignal);
  }

  if (opts?.escalateAmbiguousTo && ambiguous) {
    const lifted = maxTier(recommendedTier, opts.escalateAmbiguousTo);
    if (lifted !== recommendedTier) {
      recommendedTier = lifted;
      signals.push('override:escalate_ambiguous');
    }
  }
  if (opts?.minTier) {
    const lifted = maxTier(recommendedTier, opts.minTier);
    if (lifted !== recommendedTier) {
      recommendedTier = lifted;
      signals.push('override:min_tier');
    }
  }

  let taskKind: AutoRouteTaskKind;
  if (recommendedTier === 'high' || reasoningHitCount >= 2 || dimensions.domainSpecificity >= 0.5) {
    taskKind = 'reasoning_arch';
  } else if (
    dimensions.agenticTask >= 0.5 &&
    (dimensions.codePresence > 0 || dimensions.multiStepPatterns > 0 || dimensions.scopeBreadth > 0)
  ) {
    taskKind = 'code_agent';
  } else if (dimensions.codePresence > 0 || dimensions.technicalTerms >= 0.33 || imperativeHitCount >= 1) {
    taskKind = isTypoOnly ? 'simple_qa' : 'code_edit';
  } else {
    taskKind = 'simple_qa';
  }

  let category: AutoRouteCategory;
  if (recommendedTier === 'high') {
    category =
      reviewAuditHitCount >= 1 && imperativeHitCount === 0 && agenticHitCount <= 2
        ? 'review_audit'
        : 'architecture_orchestration';
  } else if (reviewAuditHitCount >= 1 && imperativeHitCount === 0) {
    category = 'review_audit';
  } else if (
    opsDiagnosticHitCount >= 1 &&
    recommendedTier === 'low' &&
    imperativeHitCount === 0 &&
    reviewAuditHitCount === 0
  ) {
    category = 'ops_diagnostic';
  } else if (recommendedTier === 'medium') {
    category = 'feature_impl';
  } else if (recommendedTier === 'low' || taskKind === 'code_edit') {
    category = 'targeted_edit';
  } else {
    category = 'quick_lookup';
  }

  let workloadRole: WorkloadRole;
  let preferredCapabilities: string[];
  const isSystemWide =
    dimensions.scopeBreadth >= 0.5 || SYSTEM_WIDE_PATTERNS.some((re) => re.test(lower));
  const isDeepAuditSecurity = DEEP_AUDIT_SECURITY_PATTERNS.some((re) => re.test(lower));
  const hasSystemMutation =
    imperativeHitCount >= 1 ||
    rewrite === 'high' ||
    rewrite === 'high_unnamed' ||
    SYSTEM_MUTATION_RE.test(lower);

  if (isDesign3d) {
    workloadRole = 'deep_architect';
    preferredCapabilities = ['design_3d', 'orchestrator', 'agentic_coding', 'reasoning', 'code'];
  } else if (recommendedTier === 'high') {
    if (
      (category === 'review_audit' && !hasSystemMutation) ||
      (isDeepAuditSecurity && reviewAuditHitCount >= 1 && !hasSystemMutation)
    ) {
      workloadRole = 'deep_audit';
      preferredCapabilities = [...WORKLOAD_ROLE_CAPABILITIES.deep_audit];
    } else if (isSystemWide) {
      workloadRole = 'system_architect';
      if (
        hasSystemMutation &&
        (dimensions.multiStepPatterns >= 0.5 ||
          dimensions.agenticTask >= 0.5 ||
          dimensions.codePresence > 0)
      ) {
        preferredCapabilities = [
          'orchestrator_system',
          'system_architecture',
          'deep_reasoning',
          'architecture',
        ];
      } else {
        preferredCapabilities = [...WORKLOAD_ROLE_CAPABILITIES.system_architect];
      }
    } else if (
      reasoningHitCount === 0 &&
      domainHitCount === 0 &&
      reviewAuditHitCount === 0 &&
      (codeHitCount >= 2 || agenticHitCount >= 2)
    ) {
      workloadRole = 'agentic_coding';
      preferredCapabilities = [...WORKLOAD_ROLE_CAPABILITIES.agentic_coding];
    } else {
      workloadRole = 'deep_architect';
      // Design that also changes code goes to the native orchestrator; read-only design does not.
      preferredCapabilities = hasSystemMutation
        ? ['orchestrator', 'agentic_coding', 'reasoning', 'code']
        : [...WORKLOAD_ROLE_CAPABILITIES.deep_architect];
    }
  } else if (category === 'review_audit') {
    workloadRole = 'deep_audit';
    preferredCapabilities = [...WORKLOAD_ROLE_CAPABILITIES.deep_audit];
  } else if (recommendedTier === 'medium') {
    workloadRole =
      opsDiagnosticHitCount >= 1 && imperativeHitCount === 0 && codeHitCount === 0
        ? 'ops_diagnostic'
        : 'agentic_coding';
    preferredCapabilities = [...WORKLOAD_ROLE_CAPABILITIES[workloadRole]];
  } else if (category === 'ops_diagnostic' || (opsDiagnosticHitCount >= 1 && imperativeHitCount === 0)) {
    workloadRole = 'ops_diagnostic';
    preferredCapabilities = [...WORKLOAD_ROLE_CAPABILITIES.ops_diagnostic];
  } else if (recommendedTier === 'low' || category === 'targeted_edit' || taskKind === 'code_edit') {
    workloadRole = 'targeted_edit';
    preferredCapabilities = [...WORKLOAD_ROLE_CAPABILITIES.targeted_edit];
  } else {
    workloadRole = 'fast_triage';
    preferredCapabilities = [...WORKLOAD_ROLE_CAPABILITIES.fast_triage];
  }

  const loadLevel = tierToLoadLevel(recommendedTier);
  const topDims = (Object.keys(dimensions) as AutoRouteDimensionKey[])
    .filter((k) => k !== 'simpleIndicators' && dimensions[k] > 0)
    .sort((a, b) => dimensions[b] * DIMENSION_WEIGHTS[b] - dimensions[a] * DIMENSION_WEIGHTS[a])
    .slice(0, 3);

  const reasonParts = [
    `tier=${recommendedTier}`,
    `load=${loadLevel}`,
    `role=${workloadRole}`,
    `kind=${taskKind}`,
    `category=${category}`,
    `score=${score}`,
    `dims=${topDims.length > 0 ? topDims.join(',') : 'none'}`,
  ];
  if (ambiguous) {
    reasonParts.push('ambiguous=true');
  }
  if (floorRule) {
    reasonParts.push(`rule=${floorRule}`);
  }
  if (simpleCapped) {
    reasonParts.push('rule=cap:short_simple');
  }

  return {
    recommendedTier,
    loadLevel,
    category,
    workloadRole,
    preferredCapabilities,
    confidence,
    ambiguous,
    score,
    taskKind,
    dimensions,
    signals,
    reason: reasonParts.join(' '),
  };
}
