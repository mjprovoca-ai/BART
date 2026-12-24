const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");

const bar = (n) => ethers.parseEther(String(n));
const DAY = 86400;
const FOR = 1;

async function deploy() {
  const [owner, team, marketing, liquidity, alice, ...others] = await ethers.getSigners();
  const token = await ethers.deployContract("BARToken", [team.address, marketing.address, liquidity.address]);
  const dao = await ethers.deployContract("BARDAO", [token.target]);
  const sale = await ethers.deployContract("BARTokenSale", [token.target]);
  await token.setSaleContract(sale.target);
  await token.setDAOTreasury(dao.target);
  return { owner, team, marketing, liquidity, alice, others, token, dao, sale };
}

const treasuryTransfer = (token, to, amount) => token.interface.encodeFunctionData("transfer", [to, amount]);

describe("BARToken", () => {
  it("mints the documented allocations", async () => {
    const { token, sale, dao, marketing, liquidity } = await loadFixture(deploy);
    expect(await token.balanceOf(sale.target)).to.equal(bar(40_000_000));
    expect(await token.balanceOf(dao.target)).to.equal(bar(30_000_000));
    expect(await token.balanceOf(marketing.address)).to.equal(bar(10_000_000));
    expect(await token.balanceOf(liquidity.address)).to.equal(bar(5_000_000));
  });

  it("locks team tokens for two years", async () => {
    const { token, team } = await loadFixture(deploy);
    await expect(token.releaseTeamTokens()).to.be.revertedWith("Team tokens still locked");
    await time.increase(730 * DAY);
    await token.releaseTeamTokens();
    expect(await token.totalSupply()).to.equal(await token.TOTAL_SUPPLY());
    expect(await token.balanceOf(team.address)).to.equal(bar(15_000_000));
    await expect(token.releaseTeamTokens()).to.be.revertedWith("Team tokens already released");
  });

  it("gives wallets voting power automatically, but not the sale or treasury", async () => {
    const { token, marketing, alice, sale, dao } = await loadFixture(deploy);
    await token.connect(marketing).transfer(alice.address, bar(100));
    expect(await token.getVotes(alice.address)).to.equal(bar(100));
    expect(await token.getVotes(sale.target)).to.equal(0);
    expect(await token.getVotes(dao.target)).to.equal(0);
  });

  it("keeps a delegation the holder chose", async () => {
    const { token, marketing, alice, others } = await loadFixture(deploy);
    await token.connect(alice).delegate(others[0].address);
    await token.connect(marketing).transfer(alice.address, bar(100));
    expect(await token.getVotes(alice.address)).to.equal(0);
    expect(await token.getVotes(others[0].address)).to.equal(bar(100));
  });
});

describe("BARTokenSale", () => {
  it("enforces the whitelist, limits and price in the seed phase", async () => {
    const { token, sale, alice } = await loadFixture(deploy);
    const buy = (eth) => sale.connect(alice).buyTokens({ value: ethers.parseEther(eth) });
    await expect(buy("1")).to.be.revertedWith("Sale not active");
    await sale.startSeedSale();
    await expect(buy("1")).to.be.revertedWith("Not whitelisted");
    await sale.setWhitelist([alice.address], true);
    await expect(buy("0.0001")).to.be.revertedWith("Below minimum purchase");
    await expect(buy("10.1")).to.be.revertedWith("Exceeds max purchase");
    await buy("1");
    expect(await token.balanceOf(alice.address)).to.equal(bar(100_000));
  });

  it("lets only the owner withdraw funds, and unsold tokens only after the end", async () => {
    const { token, sale, owner, alice, others } = await loadFixture(deploy);
    await sale.startSeedSale();
    await sale.setWhitelist([alice.address], true);
    await sale.connect(alice).buyTokens({ value: bar(1) });
    await expect(sale.connect(alice).withdrawFunds(alice.address)).to.be.revertedWithCustomError(sale, "OwnableUnauthorizedAccount");
    await expect(sale.withdrawFunds(others[0].address)).to.changeEtherBalance(others[0], bar(1));
    await expect(sale.withdrawUnsoldTokens(owner.address)).to.be.revertedWith("Sale not ended");
    await sale.endSale();
    await sale.withdrawUnsoldTokens(owner.address);
    expect(await token.balanceOf(sale.target)).to.equal(0);
  });
});

describe("BARDAO", () => {
  it("does not let the same tokens vote again from another wallet", async () => {
    const { token, dao, marketing, alice, others } = await loadFixture(deploy);
    await token.connect(marketing).transfer(alice.address, bar(1_000_000));
    await dao.connect(alice).createProposal(0, "t", "d", token.target, treasuryTransfer(token, alice.address, bar(30_000_000)), 0);
    await dao.connect(alice).vote(1, FOR);
    await token.connect(alice).transfer(others[0].address, bar(1_000_000));
    await expect(dao.connect(others[0]).vote(1, FOR)).to.be.revertedWith("No voting power");
    await expect(dao.connect(alice).vote(1, FOR)).to.be.revertedWith("Already voted");

    await time.increase(8 * DAY);
    await expect(dao.executeProposal(1)).to.be.revertedWith("Proposal not succeeded");
    expect(await token.balanceOf(dao.target)).to.equal(bar(30_000_000));
  });

  it("ignores tokens acquired after the proposal was created", async () => {
    const { token, dao, marketing, alice } = await loadFixture(deploy);
    await dao.connect(marketing).createProposal(0, "t", "d", ethers.ZeroAddress, "0x", 0);
    await token.connect(marketing).transfer(alice.address, bar(9_000_000));
    await expect(dao.connect(alice).vote(1, FOR)).to.be.revertedWith("No voting power");
    await dao.connect(marketing).vote(1, FOR);
    expect(await dao.voteWeight(1, marketing.address)).to.equal(bar(10_000_000));
  });

  it("executes a proposal that reaches quorum and majority, once", async () => {
    const { token, dao, marketing, liquidity, alice } = await loadFixture(deploy);
    await dao.connect(marketing).createProposal(0, "t", "d", token.target, treasuryTransfer(token, alice.address, bar(1000)), 0);
    await dao.connect(marketing).vote(1, FOR);
    await dao.connect(liquidity).vote(1, 0);
    await expect(dao.executeProposal(1)).to.be.revertedWith("Voting not ended");
    await time.increase(8 * DAY);
    await dao.executeProposal(1);
    expect(await token.balanceOf(alice.address)).to.equal(bar(1000));
    await expect(dao.executeProposal(1)).to.be.revertedWith("Already executed");
  });

  it("defeats a proposal below quorum and rejects proposers below the threshold", async () => {
    const { dao, liquidity, alice } = await loadFixture(deploy);
    await expect(dao.connect(alice).createProposal(0, "t", "d", ethers.ZeroAddress, "0x", 0)).to.be.revertedWith("Insufficient tokens to propose");
    await dao.connect(liquidity).createProposal(0, "t", "d", ethers.ZeroAddress, "0x", 0);
    await dao.connect(liquidity).vote(1, FOR);
    await time.increase(8 * DAY);
    expect(await dao.getProposalState(1)).to.equal(2);
  });
});
