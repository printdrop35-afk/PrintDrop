import "@fontsource/poppins/400.css"; import "@fontsource/poppins/700.css";
import "@fontsource/montserrat/400.css"; import "@fontsource/montserrat/700.css";
import "@fontsource/playfair-display/400.css"; import "@fontsource/playfair-display/700.css";
import "@fontsource/lora/400.css"; import "@fontsource/lora/700.css";
import { CSS_FONT, PT_TO_MM, assetUrl, starPoints, type DesignPage, type DesignSpecs } from "@/lib/studio-types";

/** Lightweight SVG rendering of a design page (thumbnails, concept choices, print preview). */
export function PageThumb({ page, specs, className, showGuides = false, testId, assetSrc = assetUrl }: {
  page: DesignPage; specs: DesignSpecs; className?: string; showGuides?: boolean; testId?: string; assetSrc?: (id: string) => string;
}) {
  const { width_mm: w, height_mm: h, bleed_mm: b, safe_mm: s } = specs;
  const vb = showGuides ? `${-b} ${-b} ${w + 2 * b} ${h + 2 * b}` : `0 0 ${w} ${h}`;
  return (
    <svg viewBox={vb} className={className} data-testid={testId} role="img" aria-label={`Aperçu ${page.name}`} style={{ background: "#fff" }}>
      <defs><clipPath id={`clip-${page.name}`}><rect x={-b} y={-b} width={w + 2 * b} height={h + 2 * b} /></clipPath></defs>
      <g clipPath={`url(#clip-${page.name})`}>
        <rect x={-b} y={-b} width={w + 2 * b} height={h + 2 * b} fill={page.background || "#fff"} />
        {page.elements.map((el) => {
          const t = `rotate(${el.rotation || 0} ${el.x} ${el.y})`;
          const common = { fill: el.fill || "none", stroke: el.stroke || "none", strokeWidth: el.strokeWidth || 0, opacity: el.opacity ?? 1 };
          if (el.type === "rect") return <rect key={el.id} transform={t} x={el.x} y={el.y} width={el.w} height={el.h} rx={el.radius || 0} {...common} />;
          if (el.type === "ellipse") return <ellipse key={el.id} transform={t} cx={el.x + el.w / 2} cy={el.y + el.h / 2} rx={el.w / 2} ry={el.h / 2} {...common} />;
          if (el.type === "line") return <line key={el.id} transform={t} x1={el.x} y1={el.y} x2={el.x + el.w} y2={el.y + el.h} stroke={el.stroke || "#111"} strokeWidth={el.strokeWidth || 0.3} />;
          if (el.type === "triangle") return <polygon key={el.id} transform={t} points={`${el.x + el.w / 2},${el.y} ${el.x + el.w},${el.y + el.h} ${el.x},${el.y + el.h}`} {...common} />;
          if (el.type === "star") {
            const p = starPoints(el.w, el.h); const pts = [];
            for (let i = 0; i < p.length; i += 2) pts.push(`${el.x + p[i]},${el.y + p[i + 1]}`);
            return <polygon key={el.id} transform={t} points={pts.join(" ")} {...common} />;
          }
          if (el.type === "image" && el.assetId) return <image key={el.id} transform={t} href={assetSrc(el.assetId)} x={el.x} y={el.y} width={el.w} height={el.h} preserveAspectRatio={el.fit === "stretch" ? "none" : "xMidYMid meet"} />;
          if (el.type === "qr") return <g key={el.id} transform={t}><rect x={el.x} y={el.y} width={el.w} height={el.h} fill="#fff" stroke="#111" strokeWidth={0.3} /><text x={el.x + el.w / 2} y={el.y + el.h / 2} fontSize={Math.min(el.w, el.h) / 4} textAnchor="middle" dominantBaseline="middle">QR</text></g>;
          if (el.type === "text") {
            const size = (el.fontSize || 10) * PT_TO_MM;
            const anchor = el.align === "center" ? "middle" : el.align === "right" ? "end" : "start";
            const x = el.align === "center" ? el.x + el.w / 2 : el.align === "right" ? el.x + el.w : el.x;
            return (
              <text key={el.id} transform={t} x={x} y={el.y + size * 0.95} fontSize={size} fill={el.color || "#111"} textAnchor={anchor}
                fontFamily={CSS_FONT[el.fontFamily || "Helvetica"]} fontWeight={el.bold ? 700 : 400}>
                {(el.text || "").split("\n").map((ln, i) => <tspan key={i} x={x} dy={i === 0 ? 0 : size * 1.2}>{ln}</tspan>)}
              </text>
            );
          }
          return null;
        })}
      </g>
      {showGuides && (
        <g fill="none" strokeWidth={0.3} vectorEffect="non-scaling-stroke">
          {b > 0 && <rect x={-b} y={-b} width={w + 2 * b} height={h + 2 * b} stroke="#EF4444" strokeDasharray="1.5 1" />}
          <rect x={0} y={0} width={w} height={h} stroke="#111827" />
          <rect x={s} y={s} width={w - 2 * s} height={h - 2 * s} stroke="#10B981" strokeDasharray="1.5 1" />
        </g>
      )}
    </svg>
  );
}
