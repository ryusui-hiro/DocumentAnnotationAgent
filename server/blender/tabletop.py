"""Runs one pick-and-place task with Blender's Bullet rigid-body physics.

    blender --background --factory-startup --python tabletop.py -- input.json events.jsonl

The input is data only: numbers and ids that server/blenderSimulation.ts has already checked. Nothing in it is ever
evaluated or used as a path. Each line of the output is one observation read back from the physics world.

The gripper is simplified: a breakable joint at one point that holds the nearest object within reach. It has no
fingers and no arm, and it collides with nothing itself. This is not a validated model of any robot.
"""
import json
import math
import sys

import bpy
from mathutils import Euler

# Bullet is unreliable with things a few centimetres across, so 1 Blender unit is 100 mm and gravity is scaled to match.
MM = 0.01
FPS = 60
SUBSTEPS = 10
GRAVITY = 9.81 * 10
SETTLE = 0.5
SLIP = 5.0  # mm between the gripper and the object it holds before the hold counts as lost


def main(source, target):
    with open(source, encoding="utf-8") as file:
        task = json.load(file)
    with open(target, "a", encoding="utf-8") as out:
        Bench(task, out).run()


class Bench:
    def __init__(self, task, out):
        self.task, self.out, self.frame = task, out, 1
        self.robot = task["robot"]
        self.every = max(1, round(FPS / task["samplesPerSecond"]))
        bpy.ops.wm.read_factory_settings(use_empty=True)
        self.scene = scene = bpy.context.scene
        scene.render.fps = FPS
        scene.gravity = (0, 0, -GRAVITY)
        bpy.ops.rigidbody.world_add()
        self.world = world = scene.rigidbody_world
        world.collection = bpy.data.collections.new("bodies")
        world.constraints = bpy.data.collections.new("holds")
        world.substeps_per_frame = SUBSTEPS
        world.solver_iterations = 30
        world.point_cache.frame_start = 1
        world.point_cache.frame_end = scene.frame_end = 20000

        table = task["table"]
        self.body(table["x"], table["y"], -50, table["width"], table["depth"], 100, 0, None)
        for item in task["obstacles"]:
            self.body(item["x"], item["y"], item["height"] / 2, item["width"], item["depth"], item["height"], item["yaw"], None)
        self.objects, self.grips, self.holds = {}, {}, {}
        for item in task["objects"]:
            place = (item["x"], item["y"], item["height"] / 2)
            thing = self.body(*place, item["width"], item["depth"], item["height"], item["yaw"], item, item["shape"])
            grip = self.body(*place, 10, 10, 10, item["yaw"], None, layer=1)
            grip.rigid_body.type = "ACTIVE"
            grip.rigid_body.kinematic = True
            empty = bpy.data.objects.new("hold", None)
            scene.collection.objects.link(empty)
            world.constraints.objects.link(empty)
            hold = empty.rigid_body_constraint
            hold.type, hold.object1, hold.object2 = "FIXED", grip, thing
            hold.disable_collisions, hold.enabled, hold.use_breaking = True, False, True
            # Newtons, in scaled units, as the largest impulse of one physics step.
            hold.breaking_threshold = self.robot["gripForce"] * 10 / (FPS * SUBSTEPS)
            self.objects[item["id"]], self.grips[item["id"]], self.holds[item["id"]] = thing, grip, hold
        self.gripper = [table["x"], table["y"], self.robot["carryHeight"]]
        self.operation = self.held = ""
        scene.frame_set(1)

    def body(self, x, y, z, width, depth, height, yaw, moving, shape="box", layer=0):
        if shape == "cylinder":
            count = 32
            ring = [(math.cos(2 * math.pi * i / count) / 2, math.sin(2 * math.pi * i / count) / 2) for i in range(count)]
            points = [(px, py, pz) for pz in (-0.5, 0.5) for px, py in ring]
            faces = [tuple(range(count)), tuple(range(count, 2 * count))] + [(i, (i + 1) % count, count + (i + 1) % count, count + i) for i in range(count)]
        else:
            points = [(a, b, c) for a in (-0.5, 0.5) for b in (-0.5, 0.5) for c in (-0.5, 0.5)]
            faces = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
        mesh = bpy.data.meshes.new("body")
        mesh.from_pydata([(px * width * MM, py * depth * MM, pz * height * MM) for px, py, pz in points], [], faces)
        thing = bpy.data.objects.new("body", mesh)
        self.scene.collection.objects.link(thing)
        thing.location = (x * MM, y * MM, z * MM)
        thing.rotation_euler = (0, 0, math.radians(yaw))
        self.world.collection.objects.link(thing)
        rigid = thing.rigid_body
        rigid.type = "ACTIVE" if moving else "PASSIVE"
        rigid.collision_shape = "CYLINDER" if shape == "cylinder" else "BOX"
        rigid.mass = moving["mass"] if moving else 1
        # Bullet multiplies the two frictions, so the table's is 1 and the object's is the value given.
        rigid.friction = moving["friction"] if moving else 1
        rigid.restitution = 0
        rigid.use_margin, rigid.collision_margin = True, 0
        rigid.use_deactivation = False
        rigid.collision_collections = [index == layer for index in range(20)]
        return thing

    def matrix(self, name):
        return self.objects[name].evaluated_get(bpy.context.evaluated_depsgraph_get()).matrix_world

    def pose(self, name):
        matrix = self.matrix(name)
        x, y, z = (value / MM for value in matrix.translation)
        up = max(-1, min(1, matrix.col[2][2]))
        return {"id": name, "x": round(x, 3), "y": round(y, 3), "z": round(z, 3), "yaw": round(math.degrees(math.atan2(matrix.col[0][1], matrix.col[0][0])), 3), "tilt": round(math.degrees(math.acos(up)), 3)}

    def say(self, event):
        x, y, z = (round(value, 3) for value in self.gripper)
        line = {"t": round((self.frame - 1) * 1000 / FPS), "event": event, "operationId": self.operation, "objectId": self.held, "gripper": {"x": x, "y": y, "z": z}, "objects": [self.pose(name) for name in self.objects]}
        self.out.write(json.dumps(line) + "\n")
        self.out.flush()

    def step(self, count=1):
        for _ in range(count):
            self.frame += 1
            self.scene.frame_set(self.frame)
            if (self.frame - 1) % self.every == 0:
                self.say("pose")

    def move(self, x, y, z, turn=None):
        """Moves the gripper and whatever it holds. False: the hold broke on the way."""
        start = list(self.gripper)
        grip = self.grips.get(self.held)
        if grip:
            origin, yaw = grip.location.copy(), grip.rotation_euler.z
            # The short way round, whichever way the turn was written.
            change = 0 if turn is None else (math.radians(turn) - yaw + math.pi) % (2 * math.pi) - math.pi
        distance = math.dist(start, (x, y, z))
        steps = math.ceil(max(0.2, distance / self.robot["speed"]) * FPS)
        for index in range(1, steps + 1):
            share = index / steps
            share = share * share * (3 - 2 * share)
            self.gripper = [a + (b - a) * share for a, b in zip(start, (x, y, z))]
            if grip:
                grip.location = [value + (now - before) * MM for value, now, before in zip(origin, self.gripper, start)]
                grip.rotation_euler = (0, 0, yaw + change * share)
            self.step()
            if grip and (self.matrix(self.held).translation - grip.location).length / MM > SLIP:
                return False
        return True

    def let_go(self):
        self.holds[self.held].enabled = False
        self.step(round(SETTLE * FPS))

    def perform(self, operation):
        """One operation. False: the robot stops here."""
        self.operation = operation["operationId"]
        pick, place, carry = operation["pick"], operation["place"], self.robot["carryHeight"]
        self.move(pick["x"], pick["y"], carry)
        self.move(pick["x"], pick["y"], 0)
        away = {name: math.dist((pose["x"], pose["y"]), (pick["x"], pick["y"])) for name, pose in ((name, self.pose(name)) for name in self.objects)}
        nearest = min(away, key=away.get)
        if away[nearest] > self.robot["reach"]:
            self.say("missed")
            return False
        # Close around the object where it really is, so an off-centre grasp stays off-centre.
        grip, matrix = self.grips[nearest], self.matrix(nearest)
        grip.location, grip.rotation_euler = matrix.translation, Euler((0, 0, matrix.to_euler().z))
        self.step()
        self.holds[nearest].enabled = True
        self.held = nearest
        self.say("grasped")
        if not (self.move(pick["x"], pick["y"], carry) and self.move(place["x"], place["y"], carry, place["yaw"]) and self.move(place["x"], place["y"], 0)):
            self.let_go()
            self.say("dropped")
            self.held = ""
            return False
        self.let_go()
        self.say("released")
        pose = self.pose(operation["objectId"])
        turn = abs((pose["yaw"] - place["yaw"] + 180) % 360 - 180)
        arrived = math.dist((pose["x"], pose["y"]), (place["x"], place["y"])) <= operation["tolerance"] and turn <= operation["maxTurn"]
        if not arrived:
            self.say("off-target")
        self.held = ""
        return arrived

    def run(self):
        self.say("pose")
        self.step(6)
        for operation in self.task["operations"]:
            if not self.perform(operation):
                break
        self.operation = self.held = ""
        self.step(round(SETTLE * FPS))
        self.say("end")


main(*sys.argv[sys.argv.index("--") + 1:][:2])
