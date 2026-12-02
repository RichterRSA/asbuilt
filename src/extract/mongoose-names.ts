/**
 * The collection Mongoose gives a model that doesn't name one: the model's name, lower-cased and made plural by
 * Mongoose's own rules (`lib/helpers/pluralize.js`), so `User` is `users`, `AclEntry` is `aclentries` and `Person` is
 * `people`. The first rule that matches applies.
 */
export function collectionOfModel(model: string): string {
  if (model === "system.profile" || model === "system.indexes") return model;
  const name = model.toLowerCase();
  if (UNCOUNTABLE.has(name)) return name;
  const rule = RULES.find(([pattern]) => name.match(pattern) !== null);
  return rule === undefined ? name : name.replace(rule[0], rule[1]);
}

const RULES: readonly (readonly [RegExp, string])[] = [
  [/human$/gi, "humans"],
  [/(m|wom)an$/gi, "$1en"],
  [/(pe)rson$/gi, "$1ople"],
  [/(child)$/gi, "$1ren"],
  [/^(ox)$/gi, "$1en"],
  [/(ax|test)is$/gi, "$1es"],
  [/(octop|cact|foc|fung|nucle)us$/gi, "$1i"],
  [/(alias|status|virus)$/gi, "$1es"],
  [/(bu)s$/gi, "$1ses"],
  [/(buffal|tomat|potat)o$/gi, "$1oes"],
  [/([ti])um$/gi, "$1a"],
  [/sis$/gi, "ses"],
  [/(?:([^f])fe|([lr])f)$/gi, "$1$2ves"],
  [/(hive)$/gi, "$1s"],
  [/([^aeiouy]|qu)y$/gi, "$1ies"],
  [/(x|ch|ss|sh)$/gi, "$1es"],
  [/(matr|vert|ind)ix|ex$/gi, "$1ices"],
  [/([m|l])ouse$/gi, "$1ice"],
  [/(kn|w|l)ife$/gi, "$1ives"],
  [/(quiz)$/gi, "$1zes"],
  [/^goose$/i, "geese"],
  [/s$/gi, "s"],
  [/([^a-z])$/, "$1"],
  [/$/gi, "s"],
];

const UNCOUNTABLE = new Set([
  "advice",
  "energy",
  "excretion",
  "digestion",
  "cooperation",
  "health",
  "justice",
  "labour",
  "machinery",
  "equipment",
  "information",
  "pollution",
  "sewage",
  "paper",
  "money",
  "species",
  "series",
  "rain",
  "rice",
  "fish",
  "sheep",
  "moose",
  "deer",
  "news",
  "expertise",
  "status",
  "media",
]);
