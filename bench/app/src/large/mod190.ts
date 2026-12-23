import { calc189 } from "./mod189"
export interface Node190 {
  id: number
  tag: string
  score: number
}

export type Formatter190 = (v: number) => string

export function calc190(x: number): number {
  const base: number = calc189(x) + 190
  return base
}

export function buildNode190(seed: number): Node190 {
  return { id: 190, tag: "large-190", score: calc190(seed) }
}
