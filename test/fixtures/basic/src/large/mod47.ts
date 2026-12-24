import { calc46 } from "./mod46"
export interface Node47 {
  id: number
  tag: string
  score: number
}

export type Formatter47 = (v: number) => string

export function calc47(x: number): number {
  const base: number = calc46(x) + 47
  return base
}

export function buildNode47(seed: number): Node47 {
  return { id: 47, tag: "large-47", score: calc47(seed) }
}
