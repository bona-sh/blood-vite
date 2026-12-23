import { compute1 } from "./mod1"
export interface Metric2 {
  id: number
  label: string
  value: number
}

export function compute2(n: number): number {
  return compute1(n) + 2
}

export function createMetric2(seed: number): Metric2 {
  return {
    id: 2,
    label: "module-2",
    value: compute2(seed),
  }
}
