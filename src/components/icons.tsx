// 界面图标都从这里取：Lucide 的外形，一个粗细（不管多大，屏幕上都是 1.25 像素）。
// 图标只是装饰，名字写在按钮的 aria-label 或文字上。缺哪个就在这里加一行，别处不直接画 <svg>。
// 例外：Brand.tsx 的标识、天鹅、上下文圆环，和顶栏两个收起按钮（里面那条线自己会动）。
import {
  Inbox,
  AppWindow,
  Archive,
  ArchiveRestore,
  ArrowUp,
  AtSign,
  CodeXml,
  FolderSearch,
  Bookmark,
  Bot,
  Box,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  ChevronUp,
  Circle,
  ClipboardList,
  Clock,
  Cloud,
  Copy,
  CornerDownLeft,
  CreditCard,
  Ellipsis,
  ExternalLink,
  Eye,
  EyeOff,
  File,
  FileArchive,
  FileCode,
  FileImage,
  FilePen,
  FileSpreadsheet,
  FileText,
  FileDiff,
  Files,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderTree,
  GitFork,
  Globe,
  History,
  Info,
  Keyboard,
  Laptop,
  List,
  Loader,
  MessageCircle,
  MessageCirclePlus,
  MessageSquare,
  Monitor,
  NotebookText,
  Palette,
  PencilLine,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Shield,
  SlidersHorizontal,
  Sparkles,
  SquareTerminal,
  Star,
  Target,
  Terminal,
  TextQuote,
  Trash2,
  ArrowLeftRight,
  CircleUserRound,
  LifeBuoy,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";

export interface IconProps {
  size?: number;
  className?: string;
}
export type Icon = (p: IconProps) => React.JSX.Element;

const icon =
  (Glyph: LucideIcon, base = 16, name = ""): Icon =>
  ({ size = base, className = "" }) => (
    <Glyph
      size={size}
      strokeWidth={1.25}
      absoluteStrokeWidth
      className={(name + " " + className).trim()}
      aria-hidden="true"
    />
  );

export const AgentIcon = icon(Bot);
export const InboxIcon = icon(Inbox);
export const AppWindowIcon = icon(AppWindow);
export const ArchiveIcon = icon(Archive);
export const ArrowUpIcon = icon(ArrowUp);
export const AtIcon = icon(AtSign);
export const BookmarkIcon = icon(Bookmark);
export const QuoteIcon = icon(TextQuote);
export const CalendarIcon = icon(Calendar);
export const CardIcon = icon(CreditCard);
export const CheckIcon = icon(Check);
export const ChevronDownIcon = icon(ChevronDown);
export const ChevronLeftIcon = icon(ChevronLeft);
export const ChevronRightIcon = icon(ChevronRight);
export const ChevronUpIcon = icon(ChevronUp);
export const ClockIcon = icon(Clock);
export const CloseIcon = icon(X);
export const CloudIcon = icon(Cloud);
export const CodeIcon = icon(CodeXml);
export const CopyIcon = icon(Copy);
export const DiffIcon = icon(FileDiff);
export const DotIcon = icon(Circle);
export const EnterIcon = icon(CornerDownLeft);
export const ExternalIcon = icon(ExternalLink);
export const EyeIcon = icon(Eye);
export const EyeOffIcon = icon(EyeOff);
export const FileEditIcon = icon(FilePen);
export const FileIcon = icon(FileText);
export const FilesIcon = icon(Files);
/** 项目文件夹名字前面的小图标，比文字淡一点 */
export const FolderIcon = icon(Folder, 13, "folder-ico");
export const FolderOpenIcon = icon(FolderOpen);
export const FolderPlusIcon = icon(FolderPlus);
export const ForkIcon = icon(GitFork);
export const FolderTreeIcon = icon(FolderTree);
export const GlobeIcon = icon(Globe);
export const HistoryIcon = icon(History);
export const InfoIcon = icon(Info);
export const KeyboardIcon = icon(Keyboard);
export const LaptopIcon = icon(Laptop);
export const ListIcon = icon(List);
export const ManualSortIcon = icon(ChevronsUpDown);
export const McpIcon = icon(Plug);
export const MessageIcon = icon(MessageCircle);
export const MessagePlusIcon = icon(MessageCirclePlus);
export const MoreIcon = icon(Ellipsis);
export const NoteIcon = icon(MessageSquare);
export const OutputIcon = icon(SquareTerminal);
export const PackageIcon = icon(Box);
export const PaletteIcon = icon(Palette);
export const PencilIcon = icon(PencilLine);
export const PendingIcon = icon(Loader);
export const PlanIcon = icon(ClipboardList);
export const PlusIcon = icon(Plus);
export const ProjectIcon = icon(NotebookText);
export const RefreshIcon = icon(RefreshCw);
export const RevealIcon = icon(FolderSearch);
export const RestoreIcon = icon(ArchiveRestore);
export const RewindIcon = icon(RotateCcw);
export const ScreenIcon = icon(Monitor);
export const SearchIcon = icon(Search);
export const SettingsIcon = icon(Settings);
export const ShieldIcon = icon(Shield);
export const SlidersIcon = icon(SlidersHorizontal);
export const StarIcon = icon(Star);
export const SupportIcon = icon(LifeBuoy);
export const SwapIcon = icon(ArrowLeftRight);
export const TargetIcon = icon(Target);
export const TerminalIcon = icon(Terminal);
export const ThinkIcon = icon(Sparkles);
export const TrashIcon = icon(Trash2);
export const UserIcon = icon(CircleUserRound);
export const ZapIcon = icon(Zap);

const KINDS: [RegExp, Icon][] = [
  [/\.(png|jpe?g|gif|webp|svg|ico|icns|heic|avif|bmp|tiff?)$/i, icon(FileImage)],
  [/\.(xlsx?|csv|tsv|numbers)$/i, icon(FileSpreadsheet)],
  [/\.(zip|t?gz|tar|7z|rar|xz|bz2|dmg)$/i, icon(FileArchive)],
  [/\.(md|mdx|txt|pdf|docx?|pptx?|pages|key|rtf|log)$/i, FileIcon],
  [
    /\.(tsx?|jsx?|mjs|cjs|rs|py|go|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|sh|zsh|ps1|sql|html?|css|scss|less|vue|svelte|json|jsonc|ya?ml|toml|xml|lua|dart)$/i,
    icon(FileCode),
  ],
];
const PlainFile = icon(File),
  PlainDir = icon(Folder);
/** 文件列表行首：按扩展名分几类 */
export const FileKindIcon = ({ name, dir, size = 14 }: { name: string; dir?: boolean; size?: number }) => {
  const I = dir ? PlainDir : (KINDS.find(([re]) => re.test(name))?.[1] ?? PlainFile);
  return <I size={size} className="p-fico" />;
};

/** 展开箭头：收着朝右，打开转到朝下 */
export const Caret = ({ open, size = 12 }: { open: boolean; size?: number }) => (
  <ChevronRightIcon size={size} className={open ? "caret is-open" : "caret"} />
);
