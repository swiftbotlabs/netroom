# Evidence

Written by `scripts/evidence.mjs` from the run on 2026-12-25 05:39 UTC. The visitor was a new key made for this run; the
other four firms were the practice contracts. All money is test money. Nothing here shows use by other people.

## Contracts on BSC testnet (chain 97)

| Contract | Address |
|---|---|
| Netroom | [`0xa0f97408e3bf36cd06d5461a7dfde6b964677804`](https://testnet.bscscan.com/address/0xa0f97408e3bf36cd06d5461a7dfde6b964677804) |
| PracticeDesk | [`0x4fa7a6d7efdbe9646a7b5324224cb0ea627ce0b5`](https://testnet.bscscan.com/address/0x4fa7a6d7efdbe9646a7b5324224cb0ea627ce0b5) |
| cUSDCMock (Zama's) | [`0xbD875FBC6048461f703691793049Da082CeF9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) |
| USDCMock (Zama's) | [`0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC`](https://testnet.bscscan.com/address/0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC) |

| Step | Transaction | Gas |
|---|---|---|
| deploy Netroom | [0x5eead2f7…](https://testnet.bscscan.com/tx/0x5eead2f7a62d37b7f981cb5170167d5b6f667e1f85de3f8c8bbc6cb3c83287d6) | 3,666,072 |
| deploy PracticeDesk | [0x3faae7f4…](https://testnet.bscscan.com/tx/0x3faae7f4f27d612c961650105ddb8d0e5fa54358956792edf3130b1683bf1ce8) | 6,209,973 |
| refill practice desk | [0x83baa5e3…](https://testnet.bscscan.com/tx/0x83baa5e3b42a6b30bf7d8d77fc2ab782d1e5665ae7ff21129bfa90304fe511ed) | 1,615,656 |

## Room 1: everyone pays

Owed in total **38,547**, paid **4,528** (88.3% less). The visitor owed 4,800, was owed 6,244, and
received 1,444.

| Step | Transaction | Gas |
|---|---|---|
| start practice room | [0x410cb076…](https://testnet.bscscan.com/tx/0x410cb0768b0c78dab8c7af67e26fa02e0f41bf1d6a50e6523ffcfcd477e12111) | 4,355,146 |
| submit my row | [0x30963f5b…](https://testnet.bscscan.com/tx/0x30963f5ba44a2fbcb21c95b57dcbf3d4e1173e2aadbc026e462b9b2ad325ae10) | 860,529 |
| let Netroom collect | [0xb0c0a751…](https://testnet.bscscan.com/tx/0xb0c0a7517b8b77f16503c7e55199ffb702391509ac9e62f35b67cf886f4adfa1) | 51,210 |
| agree and pay in | [0x1fee5dcb…](https://testnet.bscscan.com/tx/0x1fee5dcb36d2fb09a19c93524185462d88ae3db22f52dd03e5761b4577f768f6) | 934,002 |
| practice firms pay in | [0xb5e26557…](https://testnet.bscscan.com/tx/0xb5e265574a37fa08c026fe0e1dd18467aeefe182488557463f8b0af6f882d6a6) | 3,707,329 |
| settle | [0x74472194…](https://testnet.bscscan.com/tx/0x74472194efad0526196c09b0d23083a5c3329ceee0115751b87676f999c4ef04) | 2,714,756 |
| record the totals | [0x527caaa9…](https://testnet.bscscan.com/tx/0x527caaa9030b1232b9425b371d4dc381d5a678742af153c5ded17e360f098293) | 413,701 |

## Room 2: Dune Retail cannot pay

The room closed without settling, and the visitor got back exactly what it had paid in. The published totals are 0. The visitor, who had
paid in full, could read who was short: Dune Retail.

| Step | Transaction | Gas |
|---|---|---|
| start practice room | [0x5dd6f02d…](https://testnet.bscscan.com/tx/0x5dd6f02d06940e7f8b4cf2fb04a9084c724ae6102ed61fc54dcc5586ef9866fc) | 4,215,243 |
| submit my row | [0x7fdcf159…](https://testnet.bscscan.com/tx/0x7fdcf15988af057e3da4f31afc4dd2c5980d31bda3577ce1d5175e343beca39e) | 860,505 |
| let Netroom collect | [0x3cab9945…](https://testnet.bscscan.com/tx/0x3cab9945e21cc38721cf679660fb821ec4fd44df133a18a9dfc9ebef13664526) | 34,110 |
| agree and pay in | [0x2e057664…](https://testnet.bscscan.com/tx/0x2e057664deedb988c4aa2f18030c6a09940f46fb9367e4e701d53a94deb6757a) | 908,601 |
| practice firms pay in | [0xf7092ea3…](https://testnet.bscscan.com/tx/0xf7092ea3996fc19edec5c17a570a854a7a821e7b15de122924d2f94ce883c768) | 3,700,701 |
| settle | [0x9878d1cf…](https://testnet.bscscan.com/tx/0x9878d1cfdf8427c55482344a3e1a7d17cfa6dddc13356b5e64fe7e2fdc31190f) | 2,714,756 |
| record the totals | [0x0a38d48c…](https://testnet.bscscan.com/tx/0x0a38d48c3ece023eb53cbe78d1e16665f16f29a6acbc56746e5432bbec1e0b52) | 393,681 |

## Room 3: the same debts without Dune Retail

Owed in total **25,597**, paid **6,534** (74.5% less). Nobody entered a debt again.

| Step | Transaction | Gas |
|---|---|---|
| run again without Dune | [0x8f820ad0…](https://testnet.bscscan.com/tx/0x8f820ad0f9324b06a47205bd24508f8ebe58bf9885d71bafdc041d63e1d3adee) | 2,102,484 |
| let Netroom collect | [0x63dbd3d4…](https://testnet.bscscan.com/tx/0x63dbd3d41e1814cf973f600a4e3567495777c869cf13748ee2fe10407bcf137c) | 34,110 |
| agree and pay in | [0x8deb6e8c…](https://testnet.bscscan.com/tx/0x8deb6e8cfff9fbfb864f22932f59f1311d62a388b727c22b1dae09fb0cc5cfc4) | 893,261 |
| practice firms pay in | [0xb0d34118…](https://testnet.bscscan.com/tx/0xb0d341186f6dc8f92d796a92c3836453cce1fcb27162a548706c680e77f74de3) | 2,809,265 |
| settle | [0xff9550aa…](https://testnet.bscscan.com/tx/0xff9550aa51eaf26a003b325713991dba903c5a5b95cdf5ab53c1d16e405658fe) | 2,227,673 |
| record the totals | [0xae208df8…](https://testnet.bscscan.com/tx/0xae208df8bda8521a141e60c11e9927f6327d80c39409e664e98b3553f7fafc20) | 413,725 |

## How long it took

| Step | Slowest in this run |
|---|---|
| encrypt my row | 9.9 s |
| read my own values | 13.0 s |
| public totals | 7.5 s |

## Check it yourself

- Open `/check/1` in the app. It needs no wallet. It asks Zama's network for the totals, has the chain check the
  signatures, and compares them with what the contract stored.
- Or play it again: `cd scripts && NETROOM_KEY_FILE=/path/to/key node roundtrip.mjs bscTestnet`.
