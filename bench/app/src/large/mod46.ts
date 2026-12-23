import { calc45 } from "./mod45"
export interface Node46 {
  id: number
  tag: string
  score: number
}

export type Formatter46 = (v: number) => string

export function calc46(x: number): number {
  const base: number = calc45(x) + 46
  return base
}

export function buildNode46(seed: number): Node46 {
  return { id: 46, tag: "large-46", score: calc46(seed) }
}
