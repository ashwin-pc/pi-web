import { AppWindow, Archive, ArrowLeft, Bell, Bookmark, BookOpen, Brain, Bug, Check, CheckCircle, ChevronRight, ChevronsUpDown, Clock, Code, Columns3, Copy, CornerDownRight, createElement, Ellipsis, Expand, Flag, FlaskConical, Folder, FolderOpen, FolderTree, Funnel, GitBranch, GitFork, Heart, Hourglass, Inbox, Info, Keyboard, KeyRound, Laptop, Layers, LayoutGrid, Lightbulb, List, LoaderCircle, LogOut, Maximize2, Menu, MessageCircle, Mic, Minimize2, MoreVertical, NotebookPen, Paperclip, Pause, Pencil, Pin, Plus, RefreshCw, Rocket, RotateCcw, Route, ScrollText, Search, SendHorizontal, Server, Settings, ShieldCheck, Shrink, Smartphone, Sparkles, Square, SquarePen, Star, StickyNote, Tablet, Terminal, Trash2, TriangleAlert, WifiOff, Wrench, X, Zap } from "lucide";
import { isIconName, type IconName } from "../../server/shared/iconNames.js";

const iconNodes = {
  "app-window": AppWindow,
  archive: Archive,
  "book-open": BookOpen,
  code: Code,
  "flask-conical": FlaskConical,
  heart: Heart,
  pause: Pause,
  rocket: Rocket,
  zap: Zap,
  inbox: Inbox,
  clock: Clock,
  bug: Bug,
  wrench: Wrench,
  terminal: Terminal,
  lightbulb: Lightbulb,
  layers: Layers,
  "chevrons-up-down": ChevronsUpDown,
  "arrow-left": ArrowLeft,
  bell: Bell,
  bookmark: Bookmark,
  brain: Brain,
  check: Check,
  "circle-check": CheckCircle,
  "chevron-right": ChevronRight,
  "columns-3": Columns3,
  copy: Copy,
  "corner-down-right": CornerDownRight,
  expand: Expand,
  ellipsis: Ellipsis,
  flag: Flag,
  folder: Folder,
  "folder-open": FolderOpen,
  "folder-tree": FolderTree,
  funnel: Funnel,
  "git-branch": GitBranch,
  "git-fork": GitFork,
  info: Info,
  hourglass: Hourglass,
  "key-round": KeyRound,
  keyboard: Keyboard,
  laptop: Laptop,
  "log-out": LogOut,
  smartphone: Smartphone,
  sparkles: Sparkles,
  tablet: Tablet,
  "loader-circle": LoaderCircle,
  "layout-grid": LayoutGrid,
  list: List,
  menu: Menu,
  mic: Mic,
  "message-circle": MessageCircle,
  "more-vertical": MoreVertical,
  "notebook-pen": NotebookPen,
  paperclip: Paperclip,
  pencil: Pencil,
  pin: Pin,
  plus: Plus,
  "refresh-cw": RefreshCw,
  "rotate-ccw": RotateCcw,
  route: Route,
  "scroll-text": ScrollText,
  search: Search,
  "send-horizontal": SendHorizontal,
  server: Server,
  settings: Settings,
  "shield-check": ShieldCheck,
  shrink: Shrink,
  square: Square,
  "square-pen": SquarePen,
  star: Star,
  "sticky-note": StickyNote,
  "trash-2": Trash2,
  "triangle-alert": TriangleAlert,
  "wifi-off": WifiOff,
  "maximize-2": Maximize2,
  "minimize-2": Minimize2,
  x: X,
// The shared list names every icon. `satisfies` fails to compile if an icon is
// listed there and not drawn here, or drawn here and not listed there.
} as const satisfies Record<IconName, unknown>;

export { isIconName };
export type { IconName };

export function iconElement(name: IconName) {
  return createElement(iconNodes[name], { "aria-hidden": "true" });
}

export function setIcon(element: HTMLElement, name: IconName) {
  element.textContent = "";
  element.append(iconElement(name));
}
