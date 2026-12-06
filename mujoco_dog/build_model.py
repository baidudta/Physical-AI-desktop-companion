"""Build the free-standing, four-servo MJCF using original v13.7 print meshes (mm)."""

from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parent
xml = """<mujoco model="v13.7 open chassis - four servos">
  <compiler angle="degree" meshdir="assets"/>
  <option timestep="0.002" integrator="implicitfast" iterations="35" gravity="0 0 -9.81"/>
  <statistic center="0 0 .055" extent=".34"/>
  <visual><global offwidth="1280" offheight="720"/><map znear=".008" zfar="60"/><quality shadowsize="2048"/><headlight ambient=".43 .43 .46" diffuse=".55 .55 .55" specular=".12 .12 .12"/></visual>
  <default>
    <geom friction="0.8 0.002 0.0001" solref=".008 1" solimp=".9 .95 .001" condim="3"/>
    <default class="visual"><geom contype="0" conaffinity="0" group="2" mass="0"/></default>
    <default class="proxy"><geom contype="2" conaffinity="1" group="3" rgba=".8 .36 .2 .25"/></default>
  </default>
  <asset>
    <texture name="check" type="2d" builtin="checker" rgb1=".39 .47 .50" rgb2=".51 .59 .61" width="256" height="256"/>
    <material name="floor_mat" texture="check" texrepeat="5 5" texuniform="true" reflectance=".03"/>
    <material name="frame" rgba=".19 .22 .245 1" specular=".24" shininess=".18"/>
    <material name="leg_mat" rgba=".12 .145 .16 1" specular=".30"/>
    <material name="servo_blue" rgba=".075 .24 .61 1"/>
    <mesh name="chassis_stl" file="01_chassis_x1.stl" scale=".001 .001 .001"/>
  </asset>
  <worldbody>
    <light pos="0 -.7 1.3" dir="0 .45 -1" directional="true" diffuse=".82 .79 .72"/>
    <light pos="0 .7 .9" dir="0 -.5 -1" directional="true" castshadow="false" diffuse=".35 .43 .47"/>
    <geom name="ground" type="plane" size="0 0 .05" material="floor_mat" contype="1" conaffinity="2"/>
    <body name="chassis" pos="0 0 .037"><freejoint name="free_base"/>
      <inertial pos="0 0 .009" mass=".200" diaginertia=".00027 .00040 .00048"/>
      <geom name="frame_visual" class="visual" type="mesh" mesh="chassis_stl" material="frame" quat="0 0 0 1" pos="0 0 -.020"/>
      <geom name="belly" class="proxy" type="box" size=".0683 .0534 .013" pos="0 0 -.007"/>
      <site name="underbody" type="box" pos="0 0 -.007" size=".069 .054 .014" rgba="0 0 0 0"/>
      <geom name="front_marker" class="visual" type="box" pos=".0689 0 -.003" size=".0008 .012 .002" rgba=".16 .83 .66 1"/>
    </body>
  </worldbody><actuator/><sensor><touch name="belly_load" site="underbody"/></sensor>
</mujoco>"""


def make():
    root = ET.fromstring(xml)
    chassis = root.find("worldbody/body")
    # A few simple colliders approximate the tall corner posts when the robot tips.
    for x in [-0.055, 0.055]:
        for y in [-0.044, 0.044]:
            ET.SubElement(
                chassis,
                "geom",
                {
                    "class": "proxy",
                    "name": f"post_{x}_{y}",
                    "type": "box",
                    "pos": f"{x} {y} .036",
                    "size": ".005 .005 .031",
                },
            )
    # Sim +X is the front (away from the tail on CAD +X). Body origin = hip height.
    for name, idx, x, y in [
        ("FL", 4, 0.035, 0.0585),
        ("FR", 2, 0.035, -0.0585),
        ("RL", 3, -0.040, 0.0585),
        ("RR", 1, -0.040, -0.0585),
    ]:
        mesh = f"leg_{idx}"
        ET.SubElement(
            root.find("asset"),
            "mesh",
            name=mesh,
            file=f"{idx + 4:02d}_leg_{idx}_x1.stl",
            scale=".001 .001 .001",
        )
        ET.SubElement(
            chassis,
            "geom",
            {
                "name": "housing_" + name,
                "class": "visual",
                "type": "box",
                "pos": f"{x} {y * 0.75:.6f} 0",
                "size": ".011 .0117 .0063",
                "material": "servo_blue",
            },
        )
        ET.SubElement(
            chassis,
            "geom",
            {
                "name": "hub_" + name,
                "class": "visual",
                "type": "cylinder",
                "euler": "90 0 0",
                "pos": f"{x} {y * 0.93:.6f} 0",
                "size": ".0044 .0037",
                "rgba": ".72 .76 .79 1",
            },
        )
        leg = ET.SubElement(chassis, "body", name="leg_" + name, pos=f"{x} {y} 0")
        ET.SubElement(
            leg,
            "joint",
            name="hip_" + name,
            type="hinge",
            axis="0 1 0",
            range="-90 90",
            damping=".001",
            armature=".000015",
        )
        ET.SubElement(
            leg,
            "inertial",
            pos=".007 0 -.013",
            mass=".004",
            diaginertia="8e-7 9e-7 1.6e-7",
        )
        s = 1 if y > 0 else -1
        ET.SubElement(
            leg,
            "geom",
            name="foot_" + name,
            type="mesh",
            mesh=mesh,
            material="leg_mat",
            contype="2",
            conaffinity="1",
            pos=f".006835 {-s * 0.003} -.012775",
            quat=f"0 0 .70710678 {s * 0.70710678}",
        )
        ET.SubElement(
            leg,
            "site",
            name="contact_" + name,
            type="box",
            pos=".008 0 -.013",
            size=".028 .007 .028",
            rgba="0 0 0 0",
        )
        ET.SubElement(
            root.find("sensor"), "touch", name="load_" + name, site="contact_" + name
        )
        ET.SubElement(
            root.find("actuator"),
            "position",
            name="servo_" + name,
            joint="hip_" + name,
            kp="1.2",
            kv=".018",
            ctrllimited="true",
            ctrlrange="-1.570796327 1.570796327",
            forcelimited="true",
            forcerange="-.14 .14",
        )
    ET.indent(root)
    ET.ElementTree(root).write(ROOT / "dog.xml", encoding="utf-8", xml_declaration=True)


if __name__ == "__main__":
    make()
