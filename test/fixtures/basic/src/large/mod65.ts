import { calc64 } from "./mod64"
export interface Node65 {
  id: number
  tag: string
  score: number
}

export type Formatter65 = (v: number) => string

export function calc65(x: number): number {
  const base: number = calc64(x) + 65
  return base
}

export function buildNode65(seed: number): Node65 {
  return { id: 65, tag: "large-65", score: calc65(seed) }
}
