import { compute18 } from "./mod18"
export interface Metric19 {
  id: number
  label: string
  value: number
}

export function compute19(n: number): number {
  return compute18(n) + 19
}

export function createMetric19(seed: number): Metric19 {
  return {
    id: 19,
    label: "module-19",
    value: compute19(seed),
  }
}
