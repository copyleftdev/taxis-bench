import type { Metadata } from "next";
import { ComponentCorpusGym } from "@/components/component-corpus-gym";
import {
  type CorpusMode,
  isCorpusCaseId
} from "@/lib/corpus";
import {
  type Difficulty,
  normalizeSeed,
  randomSeed
} from "@/lib/entropy";

interface CorpusPageProps {
  readonly searchParams: Promise<
    Record<string, string | string[] | undefined>
  >;
}

export const metadata: Metadata = {
  title: "Taxis — Component Corpus Gym",
  description:
    "A deterministic, adversarial interface corpus for testing intent-guided browser automation."
};

export default async function CorpusPage({
  searchParams
}: CorpusPageProps) {
  const params = await searchParams;
  const seedParam = typeof params.seed === "string" ? params.seed : undefined;
  const caseParam = typeof params.case === "string" ? params.case : undefined;
  const difficultyParam =
    typeof params.difficulty === "string" ? params.difficulty : undefined;
  const modeParam = typeof params.mode === "string" ? params.mode : undefined;
  const initialDifficulty = [
    "measured",
    "hostile",
    "merciless"
  ].includes(difficultyParam ?? "")
    ? (difficultyParam as Difficulty)
    : "merciless";
  const initialMode = ["sample", "exhaustive"].includes(modeParam ?? "")
    ? (modeParam as CorpusMode)
    : "sample";

  return (
    <ComponentCorpusGym
      initialSeed={seedParam ? normalizeSeed(seedParam) : randomSeed()}
      initialCase={isCorpusCaseId(caseParam) ? caseParam : undefined}
      initialDifficulty={initialDifficulty}
      initialMode={initialMode}
    />
  );
}
