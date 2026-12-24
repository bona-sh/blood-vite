import { calc75 } from "./mod75"
export interface Node76 {
  id: number
  tag: string
  score: number
}

export type Formatter76 = (v: number) => string

export function calc76(x: number): number {
  const base: number = calc75(x) + 76
  return base
}

export function buildNode76(seed: number): Node76 {
  return { id: 76, tag: "large-76", score: calc76(seed) }
}
