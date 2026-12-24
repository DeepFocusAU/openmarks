import { RANKINGS, type Category, type Target } from "../../shared/types.ts";

export const GREY = "#5b6b78";
export type Categories = Map<number, Category>;
/** The most particular of its categories that has a colour decides. */
export const colourOf = (t: Pick<Target, "categoryId" | "groupId" | "kindId">, c: Categories) => c.get(t.kindId ?? 0)?.color ?? c.get(t.groupId ?? 0)?.color ?? c.get(t.categoryId ?? 0)?.color ?? GREY;
export const pathOf = (t: Target, c: Categories): string => {
  const main = c.get(t.categoryId ?? 0);
  if (!main) return "No category";
  const second = main.second === "source" ? t.source : c.get(t.groupId ?? 0)?.name, third = main.third === "ranking" ? t.ranking && RANKINGS[t.ranking] : c.get(t.kindId ?? 0)?.name;
  return [main.name, second, third].filter(Boolean).join(" › ");
};
