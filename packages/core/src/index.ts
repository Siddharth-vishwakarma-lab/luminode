export type StepKind =
  | 'assign'
  | 'call'
  | 'return'
  | 'branch'
  | 'loop'
  | 'exception';

export type Change = {
  name: string;
  value: string | number | boolean | null;
};

export type Step = {
  seq: number;
  line: number;
  kind: StepKind;
  changes: Change[];
  explain: string;
};
