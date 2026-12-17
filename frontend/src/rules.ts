/** "The rule in 10 seconds": what VAR has to decide, per incident type. Always about the LAW,
 * never a reconstruction, so it is accurate by design. */
export interface Rule {
  title: string;
  points: string[];
  svg: string;
}

const G = "#34883a", W = "#fff", Y = "#ffd166", R = "#ff6b81", B = "#4cc9f0";

export const RULES: Record<string, Rule> = {
  penalty: {
    title: "When is it a penalty?",
    points: [
      "There must be a foul by a defender.",
      "The foul must happen inside the penalty box.",
      "The box line counts as inside the box.",
    ],
    svg: `<svg viewBox="0 0 100 44" role="img" aria-label="A foul on the box line counts as inside the box">
      <rect width="100" height="44" rx="3" fill="${G}"/>
      <line x1="50" y1="0" x2="50" y2="44" stroke="${W}" stroke-width="1.2"/>
      <text x="74" y="8" font-size="5" fill="${W}" text-anchor="middle">inside the box</text>
      <text x="25" y="8" font-size="5" fill="${W}" text-anchor="middle">outside</text>
      <circle cx="50" cy="24" r="4" fill="${Y}"/><text x="50" y="36" font-size="4.6" fill="${Y}" text-anchor="middle">on the line = penalty</text>
      <circle cx="22" cy="24" r="4" fill="${R}"/><text x="22" y="36" font-size="4.6" fill="${R}" text-anchor="middle">free kick</text>
    </svg>`,
  },
  offside: {
    title: "When is it offside?",
    points: [
      "Look at the moment the pass is played.",
      "Is any part the attacker can score with beyond the second-last defender?",
      "Arms and hands do not count.",
    ],
    svg: `<svg viewBox="0 0 100 44" role="img" aria-label="Attacker beyond the defender line is offside">
      <rect width="100" height="44" rx="3" fill="${G}"/>
      <line x1="56" y1="2" x2="56" y2="42" stroke="${B}" stroke-width="1" stroke-dasharray="3 2"/>
      <text x="56" y="8" font-size="4.4" fill="${B}" text-anchor="middle">defender line</text>
      <circle cx="54" cy="24" r="4" fill="${R}"/><circle cx="62" cy="30" r="4" fill="${W}"/>
      <text x="80" y="40" font-size="4.6" fill="${Y}" text-anchor="middle">ahead = offside</text>
      <path d="M10 30 L 52 30" stroke="${W}" stroke-width="0.8" stroke-dasharray="2 1.5"/>
      <text x="22" y="26" font-size="4.4" fill="${W}">pass</text>
    </svg>`,
  },
  handball: {
    title: "When is it handball?",
    points: [
      "The ball must touch the hand or arm (up to the armpit).",
      "Is the arm away from the body, making the player bigger?",
      "An arm close to the body is usually not handball.",
    ],
    svg: `<svg viewBox="0 0 100 44" role="img" aria-label="Arm away from body is handball, arm by the side is not">
      <rect width="100" height="44" rx="3" fill="${G}"/>
      <g stroke="${W}" stroke-width="2" stroke-linecap="round" fill="none">
        <circle cx="25" cy="10" r="4" fill="${W}"/><line x1="25" y1="14" x2="25" y2="28"/>
        <line x1="25" y1="17" x2="22" y2="27"/><line x1="25" y1="17" x2="28" y2="27"/>
        <line x1="25" y1="28" x2="21" y2="38"/><line x1="25" y1="28" x2="29" y2="38"/>
        <circle cx="72" cy="10" r="4" fill="${W}"/><line x1="72" y1="14" x2="72" y2="28"/>
        <line x1="72" y1="17" x2="63" y2="14" stroke="${Y}"/><line x1="72" y1="17" x2="75" y2="27"/>
        <line x1="72" y1="28" x2="68" y2="38"/><line x1="72" y1="28" x2="76" y2="38"/>
      </g>
      <circle cx="60" cy="13" r="3" fill="${Y}"/>
      <text x="25" y="43" font-size="4.4" fill="${W}" text-anchor="middle">by the side: usually OK</text>
      <text x="72" y="43" font-size="4.4" fill="${Y}" text-anchor="middle">arm out: handball</text>
    </svg>`,
  },
  goal: {
    title: "When does a goal count?",
    points: [
      "The whole ball must cross the whole goal line.",
      "No foul or offside by the attacking team in the build-up.",
      "No handball by the scorer.",
    ],
    svg: `<svg viewBox="0 0 100 44" role="img" aria-label="Whole ball over whole line is a goal">
      <rect width="100" height="44" rx="3" fill="${G}"/>
      <line x1="50" y1="2" x2="50" y2="42" stroke="${W}" stroke-width="2"/>
      <circle cx="49" cy="16" r="5" fill="${W}" stroke="#111" stroke-width="0.6"/>
      <text x="25" y="18" font-size="4.6" fill="${R}" text-anchor="middle">touching = no goal</text>
      <circle cx="58" cy="32" r="5" fill="${W}" stroke="#111" stroke-width="0.6"/>
      <text x="80" y="34" font-size="4.6" fill="${Y}" text-anchor="middle">all over = goal</text>
    </svg>`,
  },
  red_card: {
    title: "When is it a red card?",
    points: [
      "Serious foul play: a tackle with excessive force or danger.",
      "Or denying an obvious goal-scoring chance with a foul.",
      "VAR checks only clear and obvious mistakes.",
    ],
    svg: `<svg viewBox="0 0 100 44" role="img" aria-label="Red card for serious foul play or denying a goal-scoring chance">
      <rect width="100" height="44" rx="3" fill="${G}"/>
      <rect x="44" y="6" width="12" height="17" rx="1.5" fill="#e11d48" transform="rotate(-8 50 14)"/>
      <text x="25" y="36" font-size="4.6" fill="${W}" text-anchor="middle">dangerous tackle</text>
      <text x="75" y="36" font-size="4.6" fill="${W}" text-anchor="middle">stops a clear chance</text>
    </svg>`,
  },
};

export function ruleStrings(): string[] {
  return Object.values(RULES).flatMap((r) => [r.title, ...r.points]);
}
