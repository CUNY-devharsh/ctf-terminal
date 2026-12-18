/* Manual pages: the commands of the lab network (cmds-net.js). See manual.js. */

const LAB = "The lab machines that run in other tabs of this browser (Kali, Parrot OS) share a private network: machine N has the address 10.0.0.N and the name machineN. This terminal joins that network as one more machine when ping, ifconfig or ip runs for the first time. It takes the lowest free number and keeps it until the tab closes. No packet leaves the computer.";
const FIXED = "The page sets the card of this terminal. It cannot be changed here.";

export default {
    ping: {
        does: "ask a lab machine in another tab whether it is there",
        usage: ["ping [OPTION]... HOST"],
        about: LAB + " HOST is a name such as machine2 or an address such as 10.0.0.2. ping sends a small packet every second and prints a line for each answer, with the time the answer took. Without -c it goes on until Ctrl+C. At the end it prints how many packets came back. The status is 0 when at least one answer came, 1 when none came and 2 when HOST cannot be reached at all. There is no internet here: other names and addresses are not reached. The lab machines can ping this terminal too. It answers pings and nothing else: every port is closed.",
        options: [
            ["-c COUNT", "stop after COUNT packets"],
            ["-i SECONDS", "wait SECONDS between packets, 1 without this option"],
            ["-W SECONDS", "wait SECONDS for each answer, 1 without this option"],
            ["-s SIZE", "send SIZE bytes of data, 56 without this option, at most 1472"],
            ["-t TTL", "let the packet pass through TTL machines, 64 without this option"],
            ["-q", "print only the first line and the totals"],
            ["-n", "print addresses only, without names"],
        ],
        noEffect: [["-4", "the lab network has only addresses of this kind"]],
        examples: [
            ["ping -c 2 -i 0.2 localhost", "two packets to this terminal itself", "browser"],
            ["ping -c 2 -i 0.2 machine1", "two packets to lab machine 1. They are answered when a tab holds that machine", "any"],
            ["ping -c 1 -W 2 10.0.0.2", "one packet to an address, with two seconds for the answer", "skip"],
        ],
        see: ["ifconfig", "ip", "hostname"],
    },
    ifconfig: {
        does: "show the network cards of this terminal",
        usage: ["ifconfig [NAME]"],
        about: LAB + " eth0 is the card on the lab network: inet is the address of this terminal there and ether is the hardware address of the card. lo is the terminal itself, at 127.0.0.1. RX and TX count the packets that came and went. With a NAME only that card is shown. " + FIXED,
        noEffect: [["-a", "all cards are shown anyway"]],
        examples: [["ifconfig", "both cards, with the address of this terminal on the lab network", "browser"], ["ifconfig eth0", "only the card on the lab network", "browser"]],
        see: ["ip", "ping", "hostname"],
    },
    ip: {
        does: "show addresses, cards, routes and neighbours",
        usage: ["ip [OPTION]... addr [show [NAME]]", "ip [OPTION]... link [show [NAME]]", "ip route", "ip neigh"],
        about: LAB + " ip addr prints the cards with their addresses, ip link the cards alone, ip route the one route of this terminal (to the lab network) and ip neigh the lab machines it has heard from, with their hardware addresses. A word can be cut short as in Linux: ip a, ip l, ip r, ip n. " + FIXED,
        options: [["-br, -brief", "one short line for each card"]],
        noEffect: [["-4", "the lab network has only addresses of this kind"], ["-c, -color", "the output has no colors here"]],
        examples: [
            ["ip addr", "the cards and the address of this terminal on the lab network", "browser"],
            ["ip -br a", "the same in two short lines", "browser"],
            ["ip route", "where packets go: the lab network, through eth0", "browser"],
            ["ping -c 1 -i 0.2 machine1; ip neigh", "the machines this terminal has heard from", "any"],
        ],
        see: ["ifconfig", "ping"],
    },
};
