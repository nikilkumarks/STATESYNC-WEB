"use client";

import Link from "next/link";
import { ArrowRight, Clock3, Layers3 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/utils";
import { titleCaseStage } from "@/utils/format";
import type { Workspace } from "@/types/workspace";

export function WorkspaceCard({ workspace }: { workspace: Workspace }) {
  return (
    <Link href={`/workspace/${workspace.id}`} className="group block">
      <Card className="h-full border-white/[0.08] bg-[#0b1626]/75 transition-all duration-200 group-hover:-translate-y-0.5 group-hover:border-blue-300/25 group-hover:bg-[#0d1a2a]">
        <CardHeader className="px-5 pb-4 pt-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-400/[0.09] text-blue-300"><Layers3 className="h-4 w-4" /></span>
              <CardTitle className="truncate text-sm font-medium">{workspace.name}</CardTitle>
            </div>
            <ArrowRight className="h-4 w-4 shrink-0 text-slate-500 transition-transform group-hover:translate-x-0.5" />
          </div>
          <CardDescription className="line-clamp-2 pl-12 text-xs leading-5">
            {workspace.description || "No description"}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex items-center justify-between gap-2 border-t border-white/[0.06] px-5 pb-4 pt-3">
          <Badge variant="secondary" className="text-[10px]">{titleCaseStage(workspace.state.workflowStage)}</Badge>
          <span className="inline-flex items-center gap-1 text-[10px] text-slate-500"><Clock3 className="h-3 w-3" />{formatDateTime(workspace.updatedAt)}</span>
        </CardContent>
        <div className="flex items-center gap-1 px-5 pb-4 text-[11px] font-medium text-blue-200 opacity-80 transition-opacity group-hover:opacity-100">Quick resume <ArrowRight className="h-3 w-3" /></div>
      </Card>
    </Link>
  );
}
