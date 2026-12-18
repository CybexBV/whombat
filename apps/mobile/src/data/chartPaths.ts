/**
 * SVG line and area path builders shared by host status charts (`data/hostStatus.ts`) and Home day charts
 * (`screens/homeBox/HomeChart.tsx`), kept apart so Home builds do not pull Whombat's host status model.
 */
const f = (n: number) => n.toFixed(1);

/** An SVG path through the values, broken where a value is null (a gap, never a dip to zero). */
export function linePath(
  values: readonly (number | null)[],
  x: (i: number) => number,
  y: (v: number) => number,
): string {
  let d = '';
  let open = false;
  values.forEach((v, i) => {
    if (v === null) {
      open = false;
      return;
    }
    d += `${open ? 'L' : 'M'}${f(x(i))} ${f(y(v))}`;
    open = true;
  });
  return d;
}

/** The wash under a line: one closed shape per unbroken run of values, down to `base`. */
export function areaPath(
  values: readonly (number | null)[],
  x: (i: number) => number,
  y: (v: number) => number,
  base: number,
): string {
  let d = '';
  let run: number[] = [];
  const close = () => {
    const first = run[0];
    const last = run.at(-1);
    if (first !== undefined && last !== undefined && run.length > 1)
      d += `${run.map((i, k) => `${k ? 'L' : 'M'}${f(x(i))} ${f(y(values[i] as number))}`).join('')}L${f(x(last))} ${f(base)}L${f(x(first))} ${f(base)}Z`;
    run = [];
  };
  values.forEach((v, i) => {
    if (v === null) close();
    else run.push(i);
  });
  close();
  return d;
}
