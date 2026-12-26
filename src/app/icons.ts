import { AppWindow, Archive, ArrowLeft, Bell, BookOpen, Bookmark, Brain, Check, CheckCircle, ChevronRight, Code, Columns3, Copy, CornerDownRight, createElement, Flag, FlaskConical, FolderTree, Funnel, GitBranch, GitFork, Heart, Hourglass, Info, Keyboard, KeyRound, Laptop, LayoutGrid, List, LoaderCircle, LogOut, Maximize2, Mic, Minimize2, Menu, MessageCircle, MoreVertical, NotebookPen, Paperclip, Pause, Pencil, Pin, Plus, Rocket, RotateCcw, Route, ScrollText, Search, SendHorizontal, Server, Settings, Smartphone, Square, SquarePen, Star, StickyNote, Tablet, Trash2, TriangleAlert, WifiOff, X, Zap } from "lucide";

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
  "rotate-ccw": RotateCcw,
  route: Route,
  "scroll-text": ScrollText,
  search: Search,
  "send-horizontal": SendHorizontal,
  server: Server,
  settings: Settings,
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
