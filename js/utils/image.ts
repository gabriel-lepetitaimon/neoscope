import { textDeserializer } from "../framework-glue/neoscopeStore";
import { DiscreteColorScale } from "./color";
import { useAsyncValue } from "./react";

export interface ImageStr {
  height: number;
  width: number;
  data: string;
}

export const parseImageString = textDeserializer<ImageStr>((imageString) => {
  const headerIndex = imageString.indexOf("|");
  const header = imageString.slice(0, headerIndex);
  const [height, width, ext] = header.split(",").map((s) => (isNaN(Number(s)) ? s : Number(s))) as [
    number,
    number,
    string,
  ];
  const data = `data:image/${ext};base64,` + imageString.slice(headerIndex + 1);
  return { height, width, data };
});

export class LabelMap {
  constructor(
    public readonly maxLabel: number = 0,
    public readonly width: number = 0,
    public readonly height: number = 0,
    public readonly data: string = "",
  ) {}

  public static parse = textDeserializer<LabelMap>((labelMapStr) => {
    if (!labelMapStr.includes("|")) return new LabelMap();
    const maxLabelIndex = labelMapStr.indexOf("|");
    const maxLabel = Number(labelMapStr.slice(0, maxLabelIndex));
    const { height, width, data } = parseImageString(labelMapStr.slice(maxLabelIndex + 1));
    return new LabelMap(maxLabel, width, height, data);
  });

  public async colorize(colorScale: DiscreteColorScale): Promise<string> {
    if (!this.data || this.width === 0 || this.height === 0) return "";
    const img = new Image();
    img.src = this.data;
    await img.decode();

    const canvas = document.createElement("canvas");
    canvas.width = this.width;
    canvas.height = this.height;

    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not get 2D rendering context");

    ctx.drawImage(img, 0, 0);
    const imageData = ctx.getImageData(0, 0, this.width, this.height);

    const lut32 = colorScale.toLUT32(this.maxLabel + 1);
    const pixels32 = new Uint32Array(imageData.data.buffer);
    const max = this.maxLabel;

    for (let i = 0; i < pixels32.length; i++) {
      const v = (pixels32[i] ^ 0xff000000) >>> 0;
      if (v === 0) pixels32[i] = 0;
      else pixels32[i] = v <= max ? lut32[v] : 0;
    }

    ctx.putImageData(imageData, 0, 0);
    const resultUrl = canvas.toDataURL("image/png");

    // Free up memory by clearing the canvas and its context
    canvas.width = 0;
    canvas.height = 0;

    return resultUrl;
  }
}

export function useColorizedLabelMap(map: LabelMap, colorScale: DiscreteColorScale): string {
  return useAsyncValue(() => (map.data ? map.colorize(colorScale) : Promise.resolve("")), [map, colorScale], "").data;
}
