/** Stroke icons from the redesign (24px grid, currentColor). Decorative unless given a label. */
type P = { size?: number; className?: string };
const base = (size = 16) => ({ width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true });

export const ArrowRight = ({ size, className = "arrow" }: P) => <svg {...base(size)} strokeWidth={2.2} className={className}><path d="M5 12h14M13 6l6 6-6 6" /></svg>;
export const Close = ({ size = 18 }: P) => <svg {...base(size)}><path d="M6 6l12 12M18 6 6 18" /></svg>;
export const Check = ({ size = 20 }: P) => <svg {...base(size)} strokeWidth={2.4}><path d="m5 12 5 5L20 7" /></svg>;
export const Upload = ({ size = 28 }: P) => <svg {...base(size)}><path d="M12 16V4M7 9l5-5 5 5M4 20h16" /></svg>;
export const FileText = ({ size = 22 }: P) => <svg {...base(size)}><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6M8 13h8M8 17h5" /></svg>;
export const Pin = ({ size = 16 }: P) => <svg {...base(size)}><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z" /><circle cx="12" cy="10" r="2.5" /></svg>;
export const LinkIcon = ({ size = 20 }: P) => <svg {...base(size)}><path d="M9 17H7a5 5 0 0 1 0-10h2M15 7h2a5 5 0 0 1 0 10h-2M8 12h8" /></svg>;
export const Chat = ({ size = 26 }: P) => <svg {...base(size)}><path d="M21 12a9 9 0 0 1-13.4 7.9L3 21l1.2-4.4A9 9 0 1 1 21 12z" /></svg>;
export const Mail = ({ size = 20 }: P) => <svg {...base(size)}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></svg>;
export const Truck = ({ size = 20 }: P) => <svg {...base(size)}><path d="M3 7h11v9H3zM14 10h4l3 3v3h-7" /><circle cx="7" cy="18" r="2" /><circle cx="17" cy="18" r="2" /></svg>;
export const Send = ({ size = 20 }: P) => <svg {...base(size)} strokeWidth={2.2}><path d="M5 12h14M13 6l6 6-6 6" /></svg>;
