import { calc37 } from "./mod37"
export interface Node38 {
  id: number
  tag: string
  score: number
}

export type Formatter38 = (v: number) => string

export function calc38(x: number): number {
  const base: number = calc37(x) + 38
  return base
}

export function buildNode38(seed: number): Node38 {
  return { id: 38, tag: "large-38", score: calc38(seed) }
}
