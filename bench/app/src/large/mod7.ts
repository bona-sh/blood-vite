import { calc6 } from "./mod6"
export interface Node7 {
  id: number
  tag: string
  score: number
}

export type Formatter7 = (v: number) => string

export function calc7(x: number): number {
  const base: number = calc6(x) + 7
  return base
}

export function buildNode7(seed: number): Node7 {
  return { id: 7, tag: "large-7", score: calc7(seed) }
}
