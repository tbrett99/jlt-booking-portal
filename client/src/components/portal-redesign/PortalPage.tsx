import type { ReactNode } from "react";

export function PortalPageHero({ eyebrow, title, description, actions, children }: {
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return <header className="portal-v2-hero">
    <div className="portal-v2-hero-copy">
      {eyebrow && <p className="portal-v2-eyebrow">{eyebrow}</p>}
      <h1>{title}</h1>
      {description && <div className="portal-v2-description">{description}</div>}
      {children}
    </div>
    {actions && <div className="portal-v2-toolbar">{actions}</div>}
  </header>;
}

export function PortalWorkspace({ main, aside, className = "", asideLabel = "Page context" }: {
  main: ReactNode;
  aside?: ReactNode;
  className?: string;
  asideLabel?: string;
}) {
  return <div className={`portal-v2-workspace ${aside ? "" : "portal-v2-workspace-single"} ${className}`}>
    <div className="portal-v2-main">{main}</div>
    {aside && <aside className="portal-v2-rail" aria-label={asideLabel}>{aside}</aside>}
  </div>;
}

export function PortalSection({ title, description, actions, children, className = "", id }: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return <section id={id} className={`portal-v2-section ${className}`}>
    <div className="portal-v2-section-head">
      <div><h2>{title}</h2>{description && <div className="portal-v2-description">{description}</div>}</div>
      {actions && <div className="portal-v2-toolbar">{actions}</div>}
    </div>
    <div className="portal-v2-section-body">{children}</div>
  </section>;
}

export function PortalMetric({ label, value, detail, tone = "neutral" }: {
  label: ReactNode;
  value: ReactNode;
  detail?: ReactNode;
  tone?: "neutral" | "teal" | "amber" | "red" | "violet" | "blue";
}) {
  return <div className={`portal-v2-metric portal-v2-metric-${tone}`}>
    <span className="portal-v2-metric-label">{label}</span>
    <strong className="portal-v2-metric-value">{value}</strong>
    {detail && <span className="portal-v2-metric-detail">{detail}</span>}
  </div>;
}

export function PortalMetricGrid({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`portal-v2-metrics ${className}`}>{children}</div>;
}
