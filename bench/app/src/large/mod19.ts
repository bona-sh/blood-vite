import { calc18 } from "./mod18"
export interface Node19 {
  id: number
  tag: string
  score: number
}

export type Formatter19 = (v: number) => string

export function calc19(x: number): number {
  const base: number = calc18(x) + 19
  return base
}

export function buildNode19(seed: number): Node19 {
  return { id: 19, tag: "large-19", score: calc19(seed) }
}
