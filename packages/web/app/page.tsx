import { EntropyGym } from "@/components/entropy-gym";
import {
  type Difficulty,
  type MissionId,
  missions,
  normalizeSeed,
  randomSeed
} from "@/lib/entropy";

interface HomeProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function Home({ searchParams }: HomeProps) {
  const params = await searchParams;
  const seedParam = typeof params.seed === "string" ? params.seed : undefined;
  const missionParam = typeof params.mission === "string" ? params.mission : undefined;
  const difficultyParam =
    typeof params.difficulty === "string" ? params.difficulty : undefined;
  const initialMission = missions.some((mission) => mission.id === missionParam)
    ? (missionParam as MissionId)
    : "coverage-termination";
  const initialDifficulty = ["measured", "hostile", "merciless"].includes(
    difficultyParam ?? ""
  )
    ? (difficultyParam as Difficulty)
    : "merciless";

  return (
    <EntropyGym
      initialSeed={seedParam ? normalizeSeed(seedParam) : randomSeed()}
      initialMission={initialMission}
      initialDifficulty={initialDifficulty}
    />
  );
}
