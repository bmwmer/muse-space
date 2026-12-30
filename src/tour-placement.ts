// Tour card / spotlight geometry. Pure logic so it can be
// unit-tested without the app: tests/tour-placement.test.mjs.
//
// The rule this module exists for: the tour card must never cover
// the element the step is pointing at when any on-screen placement
// avoids it. The old rule (right, else left, else below, else
// above, else bottom-centre) covered the target whenever no whole
// side fit — large targets (account column, opened setup details,
// room cards) and narrow windows hit that fallback on most steps.
// Here every candidate placement is scored by how much of the
// target it would cover; zero-overlap placements always win, and
// when overlap is geometrically unavoidable (target fills the
// window) the least-covering placement wins instead of a fixed
// bottom-centre.

export interface TourRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export function tourRect(left: number, top: number, width: number, height: number): TourRect {
  return { left, top, right: left + width, bottom: top + height, width, height };
}

/** The part of `rect` actually visible: inside the viewport and
 *  inside every clipping ancestor (`clips`, e.g. a scroll
 *  container that cuts the target off at its fold). Null when
 *  nothing shows (below a panel's fold, in a hidden column) —
 *  such a target gets no spotlight. Without the ancestor clips a
 *  half-scrolled target spotlights its hidden part too, and the
 *  card is scored against area the user cannot see. */
export function visibleIntersection(
  rect: TourRect,
  viewportWidth: number,
  viewportHeight: number,
  clips: TourRect[] = [],
): TourRect | null {
  let left = Math.max(0, rect.left);
  let top = Math.max(0, rect.top);
  let right = Math.min(viewportWidth, rect.right);
  let bottom = Math.min(viewportHeight, rect.bottom);
  for (const clip of clips) {
    left = Math.max(left, clip.left);
    top = Math.max(top, clip.top);
    right = Math.min(right, clip.right);
    bottom = Math.min(bottom, clip.bottom);
  }
  if (right - left <= 0 || bottom - top <= 0) return null;
  return tourRect(left, top, right - left, bottom - top);
}

/** Spotlight box: the visible part of the target plus padding,
 *  clamped inside the viewport so the outline is always fully
 *  drawn even for targets taller/wider than the window. */
export function spotlightRect(
  rect: TourRect,
  viewportWidth: number,
  viewportHeight: number,
  pad = 6,
  clips: TourRect[] = [],
): TourRect | null {
  const visible = visibleIntersection(rect, viewportWidth, viewportHeight, clips);
  if (!visible) return null;
  const left = Math.max(4, visible.left - pad);
  const top = Math.max(4, visible.top - pad);
  const right = Math.min(viewportWidth - 4, visible.right + pad);
  const bottom = Math.min(viewportHeight - 4, visible.bottom + pad);
  return tourRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
}

export interface TourPlacement {
  x: number;
  y: number;
  /** Pixels² of the target the card would cover. 0 whenever a
   *  non-covering on-screen placement exists. */
  overlap: number;
}

function overlapArea(
  x: number,
  y: number,
  cardWidth: number,
  cardHeight: number,
  target: TourRect,
): number {
  const width = Math.min(x + cardWidth, target.right) - Math.max(x, target.left);
  const height = Math.min(y + cardHeight, target.bottom) - Math.max(y, target.top);
  return width > 0 && height > 0 ? width * height : 0;
}

export interface PlaceTourCardInput {
  viewportWidth: number;
  viewportHeight: number;
  cardWidth: number;
  cardHeight: number;
  /** Visible part of the target, or null for a centred card. */
  target: TourRect | null;
  margin?: number;
  gap?: number;
}

/** Place the card fully on screen (when it fits the viewport at
 *  all), covering as little of the target as possible. Candidates
 *  are the four sides at start/centre/end alignment plus viewport
 *  corners and edge centres — together they reach every free strip
 *  around a target, including the corner a large target leaves. */
export function placeTourCardRect(input: PlaceTourCardInput): TourPlacement {
  const margin = input.margin ?? 16;
  const gap = input.gap ?? 18;
  const { viewportWidth: vw, viewportHeight: vh, cardWidth: cw, cardHeight: ch } = input;
  const clampX = (x: number) => Math.max(margin, Math.min(x, Math.max(margin, vw - cw - margin)));
  const clampY = (y: number) => Math.max(margin, Math.min(y, Math.max(margin, vh - ch - margin)));

  if (!input.target) {
    return { x: clampX((vw - cw) / 2), y: clampY((vh - ch) / 2), overlap: 0 };
  }
  const t = input.target;
  const centreX = (t.left + t.right) / 2 - cw / 2;
  const centreY = (t.top + t.bottom) / 2 - ch / 2;
  // Rank breaks ties toward the natural reading sides; overlap and
  // then closeness to the target decide first.
  const candidates: Array<{ x: number; y: number; rank: number }> = [];
  const side = (x: number, y: number, rank: number) => candidates.push({ x, y, rank });
  for (const y of [t.top, centreY, t.bottom - ch]) {
    side(t.right + gap, y, 0); // right of the target
    side(t.left - gap - cw, y, 1); // left
  }
  for (const x of [t.left, centreX, t.right - cw]) {
    side(x, t.bottom + gap, 2); // below
    side(x, t.top - gap - ch, 3); // above
  }
  const maxX = vw - cw - margin;
  const maxY = vh - ch - margin;
  for (const [x, y] of [
    [margin, margin],
    [maxX, margin],
    [margin, maxY],
    [maxX, maxY],
    [(vw - cw) / 2, margin],
    [(vw - cw) / 2, maxY],
    [margin, (vh - ch) / 2],
    [maxX, (vh - ch) / 2],
  ]) {
    side(x, y, 4);
  }

  let best: (TourPlacement & { rank: number; distance: number }) | null = null;
  for (const candidate of candidates) {
    const x = clampX(candidate.x);
    const y = clampY(candidate.y);
    const overlap = overlapArea(x, y, cw, ch, t);
    const distance = Math.hypot(
      x + cw / 2 - (t.left + t.right) / 2,
      y + ch / 2 - (t.top + t.bottom) / 2,
    );
    if (
      !best ||
      overlap < best.overlap ||
      (overlap === best.overlap &&
        (candidate.rank < best.rank ||
          (candidate.rank === best.rank && distance < best.distance)))
    ) {
      best = { x, y, overlap, rank: candidate.rank, distance };
    }
  }
  // candidates is never empty, so best is always set.
  return { x: best!.x, y: best!.y, overlap: best!.overlap };
}
