/**
 * Two-parameter item response theory, fitted by joint maximum likelihood.
 *
 * A raw pass rate confounds two things: how hard an item is and how good the
 * agents who attempted it are. IRT separates them. Each item gets a difficulty
 * and a discrimination; each agent gets an ability on a shared latent scale.
 * That is what makes agents comparable even when they face different items,
 * which is the standard resolution to the conflict between adaptive difficulty
 * and a meaningful leaderboard.
 *
 *   P(agent j solves item i) = sigmoid(a_i * (theta_j - b_i))
 *
 * The parameter that matters most here is not difficulty but **discrimination**
 * (`a_i`). An item every agent passes and an item every agent fails carry
 * exactly the same amount of information: none. A benchmark improves by getting
 * more discriminating, not by getting harder — so those degenerate items are
 * detected and reported rather than silently fitted to nonsense.
 *
 * No dependencies: plain gradient ascent, which is ample for matrices this size.
 */

export interface Response {
  readonly agentId: string;
  readonly itemId: string;
  readonly correct: boolean;
}

export interface ItemParameters {
  readonly itemId: string;
  /** Higher means harder, on the same latent scale as ability. */
  readonly difficulty: number;
  /** How sharply the item separates able agents from less able ones. */
  readonly discrimination: number;
  readonly attempts: number;
  readonly passRate: number;
}

export interface AbilityEstimate {
  readonly agentId: string;
  readonly ability: number;
  readonly attempts: number;
  readonly passRate: number;
}

export interface IrtFit {
  readonly items: readonly ItemParameters[];
  readonly abilities: readonly AbilityEstimate[];
  /**
   * Items every agent passed or every agent failed. They are excluded from the
   * fit because they carry no information, and reported because their existence
   * is itself the finding.
   */
  readonly degenerateItems: readonly {
    readonly itemId: string;
    readonly reason: "all-passed" | "all-failed";
    readonly attempts: number;
  }[];
  readonly logLikelihood: number;
  readonly iterations: number;
}

export interface FitOptions {
  readonly iterations?: number;
  readonly learningRate?: number;
}

function sigmoid(x: number): number {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const z = Math.exp(x);
  return z / (1 + z);
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function standardDeviation(values: readonly number[]): number {
  if (values.length < 2) return 1;
  const m = mean(values);
  const variance =
    values.reduce((sum, value) => sum + (value - m) ** 2, 0) / values.length;
  return Math.sqrt(variance) || 1;
}

export function fitIrt(
  responses: readonly Response[],
  options: FitOptions = {}
): IrtFit {
  const iterations = options.iterations ?? 4000;
  const learningRate = options.learningRate ?? 0.02;

  const byItem = new Map<string, Response[]>();
  const byAgent = new Map<string, Response[]>();
  for (const response of responses) {
    const item = byItem.get(response.itemId) ?? [];
    item.push(response);
    byItem.set(response.itemId, item);
    const agent = byAgent.get(response.agentId) ?? [];
    agent.push(response);
    byAgent.set(response.agentId, agent);
  }

  // Degenerate items are removed before fitting. Left in, they push their
  // difficulty to infinity and drag the whole scale with them.
  const degenerateItems: {
    itemId: string;
    reason: "all-passed" | "all-failed";
    attempts: number;
  }[] = [];
  const usableItemIds: string[] = [];
  for (const [itemId, rows] of byItem) {
    const passed = rows.filter((row) => row.correct).length;
    if (passed === 0) {
      degenerateItems.push({ itemId, reason: "all-failed", attempts: rows.length });
    } else if (passed === rows.length) {
      degenerateItems.push({ itemId, reason: "all-passed", attempts: rows.length });
    } else {
      usableItemIds.push(itemId);
    }
  }

  const usable = new Set(usableItemIds);
  const fitted = responses.filter((response) => usable.has(response.itemId));
  const agentIds = [...new Set(fitted.map((response) => response.agentId))];

  const theta = new Map<string, number>(agentIds.map((id) => [id, 0]));
  const difficulty = new Map<string, number>(usableItemIds.map((id) => [id, 0]));
  const discrimination = new Map<string, number>(usableItemIds.map((id) => [id, 1]));

  let logLikelihood = 0;
  let completed = 0;

  for (let step = 0; step < iterations; step += 1) {
    const thetaGrad = new Map<string, number>(agentIds.map((id) => [id, 0]));
    const bGrad = new Map<string, number>(usableItemIds.map((id) => [id, 0]));
    const aGrad = new Map<string, number>(usableItemIds.map((id) => [id, 0]));
    logLikelihood = 0;

    for (const response of fitted) {
      const t = theta.get(response.agentId) ?? 0;
      const b = difficulty.get(response.itemId) ?? 0;
      const a = discrimination.get(response.itemId) ?? 1;
      const p = sigmoid(a * (t - b));
      const x = response.correct ? 1 : 0;
      const residual = x - p;

      logLikelihood += x === 1 ? Math.log(p + 1e-12) : Math.log(1 - p + 1e-12);

      thetaGrad.set(response.agentId, (thetaGrad.get(response.agentId) ?? 0) + a * residual);
      bGrad.set(response.itemId, (bGrad.get(response.itemId) ?? 0) - a * residual);
      aGrad.set(response.itemId, (aGrad.get(response.itemId) ?? 0) + (t - b) * residual);
    }

    for (const id of agentIds) {
      theta.set(id, (theta.get(id) ?? 0) + learningRate * (thetaGrad.get(id) ?? 0));
    }
    for (const id of usableItemIds) {
      difficulty.set(id, (difficulty.get(id) ?? 0) + learningRate * (bGrad.get(id) ?? 0));
      // Discrimination is kept positive: a negative value would mean abler
      // agents do worse, which for this benchmark indicates a broken item
      // rather than a real parameter.
      const next = (discrimination.get(id) ?? 1) + learningRate * (aGrad.get(id) ?? 0);
      discrimination.set(id, Math.min(4, Math.max(0.05, next)));
    }

    // The latent scale is only identified up to location and spread, so anchor
    // ability to mean 0 and sd 1 each step and move difficulty with it.
    const values = agentIds.map((id) => theta.get(id) ?? 0);
    const m = mean(values);
    const sd = standardDeviation(values);
    for (const id of agentIds) theta.set(id, ((theta.get(id) ?? 0) - m) / sd);
    for (const id of usableItemIds) {
      difficulty.set(id, ((difficulty.get(id) ?? 0) - m) / sd);
      // Re-clamp *after* rescaling: the standardization multiplies by sd, so
      // clamping only during the gradient step lets a value drift back out of
      // bounds on the very next line.
      const rescaled = (discrimination.get(id) ?? 1) * sd;
      discrimination.set(id, Math.min(4, Math.max(0.05, rescaled)));
    }
    completed = step + 1;
  }

  const items: ItemParameters[] = usableItemIds.map((itemId) => {
    const rows = byItem.get(itemId) ?? [];
    return {
      itemId,
      difficulty: difficulty.get(itemId) ?? 0,
      discrimination: discrimination.get(itemId) ?? 1,
      attempts: rows.length,
      passRate: rows.filter((row) => row.correct).length / Math.max(1, rows.length)
    };
  });

  const abilities: AbilityEstimate[] = agentIds.map((agentId) => {
    const rows = byAgent.get(agentId) ?? [];
    return {
      agentId,
      ability: theta.get(agentId) ?? 0,
      attempts: rows.length,
      passRate: rows.filter((row) => row.correct).length / Math.max(1, rows.length)
    };
  });

  return {
    items: items.sort((left, right) => right.discrimination - left.discrimination),
    abilities: abilities.sort((left, right) => right.ability - left.ability),
    degenerateItems,
    logLikelihood,
    iterations: completed
  };
}

/**
 * Spearman rank correlation. Used to check a recovered ability ordering against
 * the ground truth the scripted population was built with — the fit is only
 * trustworthy if it reproduces an ordering it was never shown.
 */
export function spearman(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length || a.length < 2) return 0;
  const rank = (values: readonly number[]): number[] => {
    const order = values
      .map((value, index) => ({ value, index }))
      .sort((left, right) => left.value - right.value);
    const ranks = new Array<number>(values.length);
    for (let i = 0; i < order.length; ) {
      let j = i;
      while (j + 1 < order.length && order[j + 1]!.value === order[i]!.value) j += 1;
      const average = (i + j) / 2 + 1;
      for (let k = i; k <= j; k += 1) ranks[order[k]!.index] = average;
      i = j + 1;
    }
    return ranks;
  };
  const ra = rank(a);
  const rb = rank(b);
  const ma = mean(ra);
  const mb = mean(rb);
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < ra.length; i += 1) {
    const x = (ra[i] ?? 0) - ma;
    const y = (rb[i] ?? 0) - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  return da === 0 || db === 0 ? 0 : num / Math.sqrt(da * db);
}
