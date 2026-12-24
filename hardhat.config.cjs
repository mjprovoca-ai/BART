require("@nomicfoundation/hardhat-ethers");
require("@nomicfoundation/hardhat-chai-matchers");
const { subtask } = require("hardhat/config");
const { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } = require("hardhat/builtin-tasks/task-names");
const solc = require("solc");
const { version } = require("solc/package.json");

// Use the same npm compiler as scripts/compile.cjs, so tests exercise what gets deployed.
subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD, async () => ({
  compilerPath: require.resolve("solc/soljson.js"),
  isSolcJs: true,
  version,
  longVersion: solc.version(),
}));

module.exports = {
  solidity: {
    version,
    settings: { viaIR: true, evmVersion: "shanghai", optimizer: { enabled: true, runs: 200 } },
  },
  // artifacts/ belongs to scripts/compile.cjs and is read by scripts/deploy.cjs.
  paths: { artifacts: "./.hardhat/artifacts", cache: "./.hardhat/cache" },
};
