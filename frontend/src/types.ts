export type Stage = "check" | "on_field_review" | "at_monitor" | "decision";

export interface PathPoint extends Array<number> {
  0: number; // t
  1: number; // x (0-120)
  2: number; // y (0-80)
}

export interface ScenePlayer {
  id: string;
  team: "attack" | "defence";
  label: string;
  key: boolean;
  keeper?: boolean;
  name?: string | null;
  action?: string;
  after?: string | null;
  action_t?: number;
  path: PathPoint[];
}

export interface Scene {
  players: ScenePlayer[];
  ball: PathPoint[];
  duration: number;
  key_moment: number;
  focus: { x: number; y: number };
  overlay: { type: "contact" | "offside_line" | "goal_line"; x: number; y: number; label?: string };
  accuracy: "illustrative" | "data";
  based_on?: string;
  assumptions?: string[];
  confidence?: "low" | "medium" | "high";
}

export interface Incident {
  id: string;
  created: number;
  stage: Stage;
  history: { stage: Stage; at: number; label: string }[];
  incident_type: string;
  team: string | null;
  player: string | null;
  minute: number | null;
  headline: string;
  what_happened: string;
  audio_description: string | null;
  easy_read: string;
  captions: { t: number; text: string }[];
  checklist: string[];
  checklist_status: Record<string, "pending" | "yes" | "no">;
  poll_options: string[];
  poll: Record<string, number>;
  typical_seconds: number;
  scene: Scene;
  enriched: boolean;
  decision: { text: string; option: number; at: number } | null;
  last_caption: string | null;
  source_text: string;
}

export interface FeedLine {
  text: string;
  source: string;
  at: number;
}

export interface Prefs {
  captions: boolean;
  audio: boolean;
  calm: boolean;
  vibrate: boolean;
  lang: string;
  onboarded: boolean;
}
