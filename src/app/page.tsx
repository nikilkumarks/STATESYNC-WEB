import Link from "next/link";
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  Check,
  Cloud,
  Layers3,
  LockKeyhole,
  MonitorSmartphone,
  RotateCcw,
  Sparkles,
  Workflow,
} from "lucide-react";
import { Button } from "@/components/ui/button";

const features = [
  {
    icon: Layers3,
    title: "Capture the whole picture",
    description:
      "Keep drafts, filters, selected tools, and workflow context together as one versioned workspace.",
  },
  {
    icon: MonitorSmartphone,
    title: "Pick up where you left off",
    description:
      "Save workspace state to your account when Supabase is configured, or explore with browser-local demo data.",
  },
  {
    icon: LockKeyhole,
    title: "Recover with confidence",
    description:
      "Create sanitized snapshots and preview a previous working session before restoring it.",
  },
];

const steps = [
  ["01", "Capture", "StateSync keeps your in-progress work in a private workspace."],
  ["02", "Save a point-in-time", "Create a snapshot before a handoff or a big change."],
  ["03", "Resume with context", "Restore the working state you need from your saved workspace."],
];

export default function LandingPage() {
  return (
    <div className="min-h-screen overflow-hidden">
      <header className="relative z-10 mx-auto flex w-full max-w-7xl items-center justify-between px-5 py-5 sm:px-8">
        <Link href="/" className="flex items-center gap-3" aria-label="StateSync home">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-blue-400/20 bg-blue-400/10 text-blue-300">
            <Layers3 className="h-5 w-5" />
          </span>
          <span className="text-[15px] font-semibold tracking-tight">StateSync</span>
        </Link>
        <nav className="hidden items-center gap-8 text-sm text-slate-400 md:flex" aria-label="Main navigation">
          <a className="transition-colors hover:text-white" href="#platform">Platform</a>
          <a className="transition-colors hover:text-white" href="#how-it-works">How it works</a>
        </nav>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" asChild>
            <Link href="/login">Sign in</Link>
          </Button>
          <Button size="sm" className="hidden sm:inline-flex" asChild>
            <Link href="/dashboard">Open workspace <ArrowRight /></Link>
          </Button>
        </div>
      </header>

      <main>
        <section className="relative mx-auto grid w-full max-w-7xl gap-14 px-5 pb-24 pt-14 sm:px-8 sm:pt-20 lg:grid-cols-[1fr_0.95fr] lg:items-center lg:pb-32 lg:pt-24">
          <div className="pointer-events-none absolute -left-44 top-0 h-[34rem] w-[34rem] rounded-full bg-blue-600/10 blur-[120px]" />
          <div className="relative">
            <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-blue-300/15 bg-blue-300/[0.06] px-3 py-1.5 text-xs font-medium text-blue-200">
              <Sparkles className="h-3.5 w-3.5" />
              A calmer way to get back to work
            </div>
            <h1 className="max-w-3xl text-5xl font-semibold leading-[1.06] tracking-[-0.045em] text-white sm:text-6xl lg:text-[4.4rem]">
              Websites That
              <br />
              <span className="bg-gradient-to-r from-blue-300 via-cyan-200 to-sky-300 bg-clip-text text-transparent">
                Resume Themselves.
              </span>
            </h1>
            <p className="mt-7 max-w-xl text-base leading-7 text-slate-400 sm:text-lg">
              Capture your working state, keep it in sync with your workflow, and recover the details you need to pick
              up right where you left off.
            </p>
            <div className="mt-9 flex flex-wrap gap-3">
              <Button size="lg" className="h-12 px-6" asChild>
                <Link href="/dashboard">Explore your workspaces <ArrowRight /></Link>
              </Button>
              <Button size="lg" variant="outline" className="h-12 border-slate-700 bg-slate-950/30 px-6" asChild>
                <a href="#how-it-works">See how it works <ArrowDown /></a>
              </Button>
            </div>
            <div className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-xs text-slate-500">
              <span className="inline-flex items-center gap-2"><Check className="h-3.5 w-3.5 text-cyan-300" /> Local-first by design</span>
              <span className="inline-flex items-center gap-2"><Check className="h-3.5 w-3.5 text-cyan-300" /> Sensitive keys excluded</span>
            </div>
          </div>

          <div className="relative mx-auto w-full max-w-xl lg:ml-auto">
            <div className="absolute -inset-8 rounded-[2rem] bg-cyan-400/[0.06] blur-3xl" />
            <div className="relative rounded-2xl border border-white/[0.1] bg-[#0b1626]/90 p-3 shadow-[0_30px_100px_-40px_rgba(14,165,233,0.3)] backdrop-blur-xl sm:p-5">
              <div className="flex items-center justify-between border-b border-white/[0.07] px-2 pb-4">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-400/10 text-blue-300"><Workflow className="h-4 w-4" /></span>
                  <div><p className="text-sm font-medium text-slate-100">Product launch</p><p className="mt-0.5 text-[11px] text-slate-500">Workspace preview</p></div>
                </div>
                <span className="rounded-full border border-emerald-400/20 bg-emerald-400/[0.08] px-2.5 py-1 text-[10px] font-medium text-emerald-300">Saved locally</span>
              </div>
              <div className="grid gap-3 py-4 sm:grid-cols-[1fr_0.8fr]">
                <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-300">Launch checklist</span>
                    <span className="text-[10px] text-slate-500">3 of 5 steps</span>
                  </div>
                  <div className="mt-5 space-y-3">
                    {["Review homepage", "Approve campaign copy", "Share with the team"].map((item, index) => (
                      <div key={item} className="flex items-center gap-2.5 text-xs">
                        <span className={`flex h-4 w-4 items-center justify-center rounded-full ${index < 2 ? "bg-blue-400/15 text-blue-300" : "border border-slate-700 text-slate-600"}`}>
                          {index < 2 ? <Check className="h-2.5 w-2.5" /> : null}
                        </span>
                        <span className={index < 2 ? "text-slate-300" : "text-slate-500"}>{item}</span>
                      </div>
                    ))}
                  </div>
                  <div className="mt-6 flex items-end gap-1.5" aria-label="Illustrative activity chart">
                    {[28, 44, 35, 62, 49, 80, 57, 91, 67, 76, 52, 94, 72, 100].map((height, index) => (
                      <span key={index} className="flex-1 rounded-t-sm bg-gradient-to-t from-blue-600/70 to-cyan-300/80" style={{ height: `${height}px`, opacity: 0.45 + index * 0.035 }} />
                    ))}
                  </div>
                </div>
                <div className="space-y-3">
                  <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-4">
                    <div className="flex items-center gap-2 text-xs text-slate-400"><RotateCcw className="h-3.5 w-3.5 text-cyan-300" /> Recovery point</div>
                    <p className="mt-3 text-sm font-medium text-slate-200">Before review</p>
                    <p className="mt-1 text-[11px] text-slate-500">Snapshot · This device</p>
                  </div>
                  <div className="rounded-xl border border-blue-300/15 bg-blue-400/[0.07] p-4">
                    <div className="flex items-center gap-2 text-xs text-blue-200"><Cloud className="h-3.5 w-3.5" /> State captured</div>
                    <p className="mt-2 text-[11px] leading-5 text-slate-400">Draft, selected tools, and workflow stage are ready to resume.</p>
                  </div>
                </div>
              </div>
              <p className="px-2 pb-1 text-[10px] text-slate-600">Illustrative product preview · sample content</p>
            </div>
            <div className="absolute -bottom-5 -left-4 hidden items-center gap-2 rounded-xl border border-white/10 bg-[#111f30] px-4 py-3 shadow-xl sm:flex">
              <span className="h-2 w-2 rounded-full bg-cyan-300 shadow-[0_0_14px_rgba(103,232,249,.8)]" />
              <span className="text-xs text-slate-300">Ready when you are</span>
              <ArrowUpRight className="h-3.5 w-3.5 text-slate-500" />
            </div>
          </div>
        </section>

        <section id="platform" className="border-y border-white/[0.06] bg-white/[0.015]">
          <div className="mx-auto w-full max-w-7xl px-5 py-20 sm:px-8 lg:py-24">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-cyan-300">Built for continuity</p>
              <h2 className="mt-4 text-3xl font-semibold tracking-tight text-white sm:text-4xl">Work has context. Keep it together.</h2>
              <p className="mt-4 leading-7 text-slate-400">A page refresh shouldn’t erase the decisions, drafts, and details that got you here.</p>
            </div>
            <div className="mt-11 grid gap-4 md:grid-cols-3">
              {features.map(({ icon: Icon, title, description }, index) => (
                <article key={title} className="rounded-2xl border border-white/[0.08] bg-[#0b1626]/70 p-6 transition-colors hover:border-blue-300/20 hover:bg-[#0d1b2e]">
                  <span className={`mb-7 flex h-11 w-11 items-center justify-center rounded-xl ${index === 1 ? "bg-cyan-400/10 text-cyan-300" : "bg-blue-400/10 text-blue-300"}`}><Icon className="h-5 w-5" /></span>
                  <h3 className="text-base font-semibold text-slate-100">{title}</h3>
                  <p className="mt-3 text-sm leading-6 text-slate-400">{description}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section id="how-it-works" className="mx-auto w-full max-w-7xl px-5 py-20 sm:px-8 lg:py-24">
          <div className="grid gap-12 lg:grid-cols-[0.8fr_1.2fr]">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-cyan-300">A simple rhythm</p>
              <h2 className="mt-4 text-3xl font-semibold tracking-tight text-white sm:text-4xl">From interrupted to in-flow.</h2>
              <p className="mt-4 max-w-md text-sm leading-6 text-slate-400">StateSync helps make the transition back to work feel like a continuation, not a restart.</p>
            </div>
            <div className="divide-y divide-white/[0.08]">
              {steps.map(([number, title, description]) => (
                <div key={number} className="grid gap-3 py-5 sm:grid-cols-[3.5rem_1fr] sm:gap-5">
                  <span className="font-mono text-sm text-blue-300">{number}</span>
                  <div><h3 className="text-sm font-semibold text-slate-100">{title}</h3><p className="mt-1.5 text-sm leading-6 text-slate-400">{description}</p></div>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="mx-auto w-full max-w-7xl px-5 pb-20 sm:px-8">
          <div className="relative overflow-hidden rounded-2xl border border-blue-300/15 bg-gradient-to-br from-blue-500/10 via-[#0d1b2b] to-cyan-500/[0.06] px-6 py-10 sm:px-10 sm:py-12">
            <div className="absolute -right-20 -top-32 h-72 w-72 rounded-full bg-cyan-300/[0.07] blur-3xl" />
            <div className="relative flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
              <div><h2 className="text-2xl font-semibold tracking-tight text-white">Your work deserves a way back.</h2><p className="mt-2 text-sm text-slate-400">Create an account for private cloud storage, or explore in local demo mode.</p></div>
              <Button size="lg" className="shrink-0" asChild><Link href="/dashboard">Continue to StateSync <ArrowRight /></Link></Button>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-white/[0.06]">
        <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-5 py-7 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <div className="flex items-center gap-2"><Layers3 className="h-4 w-4 text-blue-300" /><span>StateSync · Websites That Resume Themselves</span></div>
          <p>Private account storage when configured, with a clearly labelled local demo mode.</p>
        </div>
      </footer>
    </div>
  );
}
