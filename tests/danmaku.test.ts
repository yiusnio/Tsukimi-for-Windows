import { expect, it } from "vitest";
import { lowerBoundDanmaku } from "../src/components/player/useDanmakuCanvas";
import { createDemoAccount, DEMO_ITEMS } from "../src/services/demoData";
import type { DanmakuComment } from "../src/types/media";

function makeComment(time: number, text = "x"): DanmakuComment {
  return { time, mode: 1, fontSize: 25, color: 0xffffff, text };
}

it("二分查找精确定位首条不早于目标秒数的弹幕，兼容重复时间戳与边界", () => {
  expect(lowerBoundDanmaku([], 10)).toBe(0);
  const list = [
    makeComment(1.2, "a"),
    makeComment(3.5, "b1"),
    makeComment(3.5, "b2"),
    makeComment(8.0, "c"),
    makeComment(15.4, "d"),
  ];
  expect(lowerBoundDanmaku(list, 0)).toBe(0);
  expect(lowerBoundDanmaku(list, 1.2)).toBe(0);
  expect(lowerBoundDanmaku(list, 3.5)).toBe(1);
  expect(lowerBoundDanmaku(list, 3.51)).toBe(3);
  expect(lowerBoundDanmaku(list, 20)).toBe(5);
});

it("重新创建演示账号时恢复被原地修改过的演示条目状态", () => {
  const originalName = DEMO_ITEMS[0].Name;
  DEMO_ITEMS[0].Name = "临时改动标题";
  createDemoAccount();
  expect(DEMO_ITEMS[0].Name).toBe(originalName);
});
