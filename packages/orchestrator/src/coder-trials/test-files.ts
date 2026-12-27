// Which files are tests (Coder Trials PRD, FR-464, FR-470), by the names
// that common test tools use. A test's own data (fixtures, snapshots and
// mocks) counts with it: it is put into an attempt's copy too.

/** Folders whose files are all tests, or what tests read. */
const testFolders = new Set([
  "test",
  "tests",
  "__tests__",
  "spec",
  "specs",
  "e2e",
  "testing",
  "testdata",
  "test-data",
  "test_data",
  "fixtures",
  "__fixtures__",
  "__snapshots__",
  "__mocks__",
  "cypress",
  "playwright",
]);

/** Folders of what tests read, rather than of tests. */
const dataFolders =
  /^(?:testdata|test-data|test_data|(?:__)?fixtures(?:__)?|__snapshots__|__mocks__)$/;

/** Names of tests, whatever folder they are in. */
const testNames = [
  // basket.test.ts, basket.spec.tsx, basket.e2e.js, basket_test.go
  /[._-](?:test|tests|spec|specs|e2e|cy)\.[a-z0-9]+$/i,
  // test_basket.py, test-basket.js
  /^test[_-].+\.[a-z0-9]+$/i,
  // BasketTest.java, BasketTests.cs, BasketSpec.scala
  /[a-z0-9](?:Test|Tests|TestCase|Spec|IT)\.(?:java|kt|kts|groovy|scala|cs|fs|vb|php|swift|m|dart)$/,
];

/** Names of what tests use, whatever folder it is in. */
const supportNames = [
  /\.snap$/i,
  /^conftest\.py$/i,
  /^(?:test|tests)[._-]?(?:support|utils?|helpers?|setup)\.[a-z0-9]+$/i,
  /[._-]test[._-](?:support|utils?|helpers?|setup)\.[a-z0-9]+$/i,
];

const split = (path: string) => {
  const folders = path.split("/");
  return { name: folders.pop() ?? "", folders };
};

/** Whether `path` is a test, or something only tests use. */
export function isTestFile(path: string): boolean {
  const { name, folders } = split(path);
  return (
    folders.some((folder) => testFolders.has(folder.toLowerCase())) ||
    [...testNames, ...supportNames].some((pattern) => pattern.test(name))
  );
}

/** Whether `path` is itself a test, not only what tests use. */
export function isTest(path: string): boolean {
  const { name, folders } = split(path);
  return (
    isTestFile(path) &&
    !supportNames.some((pattern) => pattern.test(name)) &&
    (testNames.some((pattern) => pattern.test(name)) ||
      (!folders.some((folder) => dataFolders.test(folder.toLowerCase())) &&
        /\.[a-z]{1,6}$/i.test(name) &&
        !/\.(?:md|txt|json|ya?ml|toml|lock)$/i.test(name)))
  );
}
