# Strategy

The bot keeps a simple BTC-denominated ledger of its own cash, positions, pending orders, latest closes, and equity. It starts with a diversified core allocation: 50% ETH, 25% SOL, and 25% RAY, using whole-percent orders that fill at the next candle open under the competition fee model.

Each held asset is protected by two exits: a 3.5% stop below its fill reference and a 6% trailing exit below its best close since entry. After an exit, the bot waits 24 steps and only re-enters with 20% when the asset is above its 32-step EMA, has gained more than 2.5% over 32 steps, breaks its prior 64-step high, and portfolio drawdown is below 2.5%. If no trade has filled by step 280, it places a minimum 20% ETH buy so the entry can satisfy the filled-trade bar.

The design favors staying invested through ordinary noise, cutting only clear damage, and avoiding frequent re-entry in falling markets.
