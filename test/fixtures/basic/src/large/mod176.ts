import { calc175 } from "./mod175"
export interface Node176 {
  id: number
  tag: string
  score: number
}

export type Formatter176 = (v: number) => string

export function calc176(x: number): number {
  const base: number = calc175(x) + 176
  return base
}

export function buildNode176(seed: number): Node176 {
  return { id: 176, tag: "large-176", score: calc176(seed) }
}
