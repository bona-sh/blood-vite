import { compute19 } from "./mod19"
export interface Metric20 {
  id: number
  label: string
  value: number
}

export function compute20(n: number): number {
  return compute19(n) + 20
}

export function createMetric20(seed: number): Metric20 {
  return {
    id: 20,
    label: "module-20",
    value: compute20(seed),
  }
}
