// Types for the browser module beside this file (served as it is, so written in JavaScript).
export declare const TAG: string;
export declare const STORAGE_KEY: string;
export declare const STYLE: string;
export declare function escapeHtml(value: unknown): string;
export declare const UNAVAILABLE: string;
export declare const NO_PREVIEW: string;
export declare function renderFacts(view: unknown, options?: { preview?: boolean; error?: string; note?: string }): string;
export declare function renderUnavailable(message?: string): string;
export declare function renderEditor(view: unknown, options?: { noNameMessage?: string }): string;
export declare function collectFields(root: ParentNode): Record<string, unknown>;
export declare function memoryKey(row: unknown): string;
export declare function toggleRemoved(row: Element): boolean;
export declare function useLastPlan(row: Element, remembered: unknown): { label: string; apply: () => void }[] | null;
export declare class ProvenanceEditor {}
