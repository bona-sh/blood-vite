import { calc170 } from "./mod170"
export interface Node171 {
  id: number
  tag: string
  score: number
}

export type Formatter171 = (v: number) => string

export function calc171(x: number): number {
  const base: number = calc170(x) + 171
  return base
}

export function buildNode171(seed: number): Node171 {
  return { id: 171, tag: "large-171", score: calc171(seed) }
}
