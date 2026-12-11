// 独自ルールのテスト（no-boolean-success-assertion）で，エラーの判定関数の宣言元として参照するファイル
export type ErrorMessage = {
  type: 'error';
  key: string;
  level: 'error' | 'warn';
};
export type Failable<T> = T | ErrorMessage;
export declare function isError<T>(value: Failable<T>): value is ErrorMessage;
export declare function isValid<T>(value: Failable<T>): value is T;
