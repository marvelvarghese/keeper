import { COVER_PRESETS, type CoverPreset } from "@saas/contracts/pages";

const FILE_ID_RE = /^file_[0-9a-f]{32}$/;
const PRESET_SET: ReadonlySet<string> = new Set(COVER_PRESETS);

export interface CoverPresetSpec {
  id: CoverPreset;
  label: string;
  light: string;
  dark: string;
}

export const COVER_PRESET_SPECS: readonly CoverPresetSpec[] = [
  {
    id: "sand",
    label: "Sand",
    light: "linear-gradient(135deg, #F5EFE6 0%, #E8DCC8 55%, #DFCBB0 100%)",
    dark: "linear-gradient(135deg, #3A3229 0%, #4A3E30 55%, #5C4B38 100%)",
  },
  {
    id: "sky",
    label: "Sky",
    light: "linear-gradient(135deg, #E8F1FD 0%, #CFE1FB 55%, #B7D2F8 100%)",
    dark: "linear-gradient(135deg, #1E2C42 0%, #243857 55%, #2B456E 100%)",
  },
  {
    id: "sage",
    label: "Sage",
    light: "linear-gradient(135deg, #EAF4EC 0%, #D1E7D7 55%, #B8D9C1 100%)",
    dark: "linear-gradient(135deg, #1E3325 0%, #264230 55%, #2F523C 100%)",
  },
  {
    id: "rose",
    label: "Rose",
    light: "linear-gradient(135deg, #FCECEE 0%, #F7D4DA 55%, #F0BCC5 100%)",
    dark: "linear-gradient(135deg, #3D2229 0%, #502B34 55%, #633440 100%)",
  },
  {
    id: "slate",
    label: "Slate",
    light: "linear-gradient(135deg, #ECEFF3 0%, #D9DFE8 55%, #C6CFDC 100%)",
    dark: "linear-gradient(135deg, #252930 0%, #303640 55%, #3C4452 100%)",
  },
  {
    id: "dusk",
    label: "Dusk",
    light: "linear-gradient(135deg, #EDE9FB 0%, #D9D0F5 55%, #C4B7EE 100%)",
    dark: "linear-gradient(135deg, #2A2440 0%, #362E54 55%, #44396B 100%)",
  },
] as const;

export type ParsedCover =
  | { kind: "none" }
  | { kind: "preset"; preset: CoverPreset; spec: CoverPresetSpec }
  | { kind: "file"; fileId: string };

export function presetCoverValue(preset: CoverPreset): string {
  return `preset:${preset}`;
}

export function parseCover(cover: string | null | undefined): ParsedCover {
  if (!cover) return { kind: "none" };
  if (cover.startsWith("preset:")) {
    const name = cover.slice("preset:".length);
    if (PRESET_SET.has(name)) {
      const spec = COVER_PRESET_SPECS.find((s) => s.id === name)!;
      return { kind: "preset", preset: spec.id, spec };
    }
    return { kind: "none" };
  }
  if (FILE_ID_RE.test(cover)) {
    return { kind: "file", fileId: cover };
  }
  return { kind: "none" };
}
