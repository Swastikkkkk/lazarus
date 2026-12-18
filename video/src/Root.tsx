import { Composition, registerRoot } from "remotion";
import { Props } from "./types";
import { computeTimeline } from "./timeline";
import { Handover } from "./Handover";

export const Root: React.FC = () => {
  return (
    <Composition<any, Props>
      id="Handover"
      component={Handover}
      durationInFrames={1}
      fps={30}
      width={1920}
      height={1080}
      defaultProps={{
        script: {
          patientName: "",
          date: "",
          headline: "",
          scenes: [],
        },
        audio: [],
      }}
      calculateMetadata={({ props }) => {
        const { totalFrames } = computeTimeline(props);
        return {
          durationInFrames: totalFrames,
        };
      }}
    />
  );
};

registerRoot(Root);