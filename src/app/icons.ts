import { ArrowLeft, Bell, Bookmark, Brain, Check, CheckCircle, ChevronRight, Copy, CornerDownRight, createElement, Flag, FolderTree, Funnel, GitBranch, GitFork, Hourglass, Info, Keyboard, KeyRound, Laptop, LayoutGrid, LoaderCircle, LogOut, Maximize2, Mic, Minimize2, Menu, MessageCircle, MoreVertical, NotebookPen, Paperclip, Pencil, Pin, RefreshCw, RotateCcw, Route, ScrollText, Search, SendHorizontal, Server, Settings, ShieldCheck, Smartphone, Square, SquarePen, Star, Tablet, Trash2, TriangleAlert, WifiOff, X } from "lucide";

const iconNodes = {
  "arrow-left": ArrowLeft,
  bell: Bell,
  bookmark: Bookmark,
  brain: Brain,
  check: Check,
  "circle-check": CheckCircle,
  "chevron-right": ChevronRight,
  copy: Copy,
  "corner-down-right": CornerDownRight,
  flag: Flag,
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
  tablet: Tablet,
  "loader-circle": LoaderCircle,
  "layout-grid": LayoutGrid,
  menu: Menu,
  mic: Mic,
  "message-circle": MessageCircle,
  "more-vertical": MoreVertical,
  "notebook-pen": NotebookPen,
  paperclip: Paperclip,
  pin: Pin,
  "refresh-cw": RefreshCw,
  "rotate-ccw": RotateCcw,
  route: Route,
  "scroll-text": ScrollText,
  search: Search,
  "send-horizontal": SendHorizontal,
  server: Server,
  settings: Settings,
  "shield-check": ShieldCheck,
  square: Square,
  pencil: Pencil,
  "square-pen": SquarePen,
  star: Star,
  "trash-2": Trash2,
  "triangle-alert": TriangleAlert,
  "wifi-off": WifiOff,
  "maximize-2": Maximize2,
  "minimize-2": Minimize2,
  x: X,
} as const;

export type IconName = keyof typeof iconNodes;

export function isIconName(value: string): value is IconName {
  return Object.prototype.hasOwnProperty.call(iconNodes, value);
}

export function iconElement(name: IconName) {
  return createElement(iconNodes[name], { "aria-hidden": "true" });
}

export function setIcon(element: HTMLElement, name: IconName) {
  element.textContent = "";
  element.append(iconElement(name));
}
