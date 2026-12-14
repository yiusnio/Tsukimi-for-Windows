// hls.js 的轻量入口没有单独发布类型声明。这里仅使用两种构建共有的播放接口。
declare module "hls.js/light" {
  export { default } from "hls.js";
}
