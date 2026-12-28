export const ACCOUNT = "1234-5678-9012";
export const ACCOUNT_ID = "123456789012";
export const USER = "basement-admin";
export const REGION = { name: "Basement", code: "us-basement-1" };

export const REGIONS = [
  { name: "US Basement (Lower Level)", code: "us-basement-1" },
  { name: "US Garage (Detached)", code: "us-garage-1" },
  { name: "US Attic (Hot)", code: "us-attic-1", note: "Opt-in required" },
  { name: "US Kitchen (Under Sink)", code: "us-kitchen-2", note: "Limited capacity" },
];

export type BinState = "Running" | "Stopped" | "Pending" | "Lid closing";

export interface Bin {
  id: string;
  name: string;
  state: BinState;
  type: "t4g.shoebox" | "m7i.tote" | "r7a.tote-xlarge" | "x2.garbage-bag-metal";
  checks: string;
  alarms: string;
  zone: string;
  address: string;
  lid: string;
  launched: string;
}

const bin = (
  id: string,
  name: string,
  state: BinState,
  type: Bin["type"],
  checks: string,
  alarms: string,
  zone: string,
  address: string,
  lid: string,
  launched: string,
): Bin => ({ id, name, state, type, checks, alarms, zone, address, lid, launched });

export const bins: Bin[] = [
  bin("bin-0f3a9c17e2b48d6a1", "misc-cables", "Running", "r7a.tote-xlarge", "2/3 checks passed", "1 in alarm", "us-basement-1a", "shelf-3-14.basement-1.compute.bins", "vol-0b71d2e4c9a35f860", "2019/03/02 21:14 GMT-8"),
  bin("bin-04d82be91f7c3a650", "soup-prod", "Running", "m7i.tote", "3/3 checks passed", "2 in alarm", "us-basement-1b", "shelf-2-07.basement-1.compute.bins", "vol-0e9914ab7dd02c3f5", "2023/11/18 09:02 GMT-8"),
  bin("bin-0a61f7d03c9be2847", "soup-prod-old", "Running", "m7i.tote", "3/3 checks passed", "No alarms", "us-basement-1b", "shelf-2-08.basement-1.compute.bins", "vol-06c5530f1be8a7d92", "2021/01/09 17:40 GMT-8"),
  bin("bin-0c0e58ab1294df736", "soup-prod-old-DO-NOT-DELETE", "Running", "r7a.tote-xlarge", "1/3 checks passed", "1 in alarm", "us-basement-1c", "shelf-5-01.basement-1.compute.bins", "vol-01d7fe2284c60b9ae", "2020/03/14 13:26 GMT-7"),
  bin("bin-07be24c5d8f1903ea", "christmas", "Stopped", "r7a.tote-xlarge", "-", "Insufficient data", "us-basement-1c", "-", "vol-0fa30976be41dc825", "2025/12/01 08:00 GMT-8"),
  bin("bin-0d95c13a7e60b42f8", "unknown-legacy", "Running", "x2.garbage-bag-metal", "0/3 checks passed", "Insufficient data", "us-basement-1d", "shelf-?-??.basement-1.compute.bins", "-", "1970/01/01 00:00 GMT"),
  bin("bin-0318ea6fd7b2c5094", "test2", "Running", "t4g.shoebox", "3/3 checks passed", "No alarms", "us-basement-1a", "shelf-3-02.basement-1.compute.bins", "vol-0982cbd41e6f7a530", "2022/06/30 23:58 GMT-7"),
  bin("bin-0be7429f0a81d6c35", "batteries-maybe-charged", "Running", "t4g.shoebox", "2/3 checks passed", "No alarms", "us-basement-1a", "shelf-3-03.basement-1.compute.bins", "vol-0470ea5c92fbd1386", "2024/08/11 11:19 GMT-7"),
  bin("bin-05a8d36c1fe974b20", "manuals-for-things-we-no-longer-own", "Running", "m7i.tote", "3/3 checks passed", "No alarms", "us-basement-1b", "shelf-2-11.basement-1.compute.bins", "vol-0cd16f83a720be945", "2018/10/27 15:05 GMT-7"),
  bin("bin-0ec1b4073d5a698f2", "winter-coats", "Lid closing", "r7a.tote-xlarge", "2/3 checks passed", "1 in alarm", "us-basement-1c", "shelf-5-02.basement-1.compute.bins", "vol-03b82ed79f14c06a5", "2024/04/02 10:33 GMT-7"),
  bin("bin-09f62a8e4bd07c1d3", "paint-that-matches-the-hallway", "Running", "m7i.tote", "1/3 checks passed", "1 in alarm", "us-basement-1d", "shelf-6-04.basement-1.compute.bins", "vol-07ea914bc0d25f836", "2017/05/20 14:47 GMT-7"),
  bin("bin-02c7e90b6af845d1f", "halloween-staging", "Stopped", "m7i.tote", "-", "No alarms", "us-basement-1c", "-", "vol-0ab35d7c08e1f4926", "2025/11/01 07:12 GMT-7"),
  bin("bin-0847fbd1c5e23a96b", "sponge-autoscaling-group", "Pending", "t4g.shoebox", "Initializing", "No alarms", "us-basement-1a", "-", "vol-0d4c6e819ab7f2053", "2026/12/28 04:31 GMT-8"),
  bin("bin-06d1a5e8f3c70b942", "tapes-vhs-migration", "Running", "m7i.tote", "3/3 checks passed", "No alarms", "us-basement-1d", "shelf-6-05.basement-1.compute.bins", "vol-0592fc07eb8d1a364", "2016/02/14 19:20 GMT-8"),
];

export const binArn = (name: string) => `arn:aws:bin:us-basement-1:123456789012:bin/${name}`;
