import { calc134 } from "./mod134"
export interface Node135 {
  id: number
  tag: string
  score: number
}

export type Formatter135 = (v: number) => string

export function calc135(x: number): number {
  const base: number = calc134(x) + 135
  return base
}

export function buildNode135(seed: number): Node135 {
  return { id: 135, tag: "large-135", score: calc135(seed) }
}
