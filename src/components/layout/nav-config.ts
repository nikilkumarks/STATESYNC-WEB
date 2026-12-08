import {
  LayoutDashboard,
  MonitorSmartphone,
  RotateCcw,
  Settings,
  Workflow,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

export const APP_NAV: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/recovery", label: "Recovery", icon: RotateCcw },
  { href: "/devices", label: "Devices", icon: MonitorSmartphone },
  { href: "/settings", label: "Settings", icon: Settings },
];

export const EDITOR_NAV: NavItem[] = [
  { href: "/dashboard", label: "Workspaces", icon: Workflow },
];
