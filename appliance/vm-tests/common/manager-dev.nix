# Point the real manager and helper at the test control and the development TUF fixtures. Every key
# behind them is a development key (release-tools/fixtures/README.md).
{ ... }:
{
  whombat.manager.controlUrl = "http://control:4600";
  whombat.manager.tuf = {
    metadataUrl = "http://control:8080/valid/metadata/";
    targetsUrl = "http://control:8080/valid/targets/";
  };
  whombat.manager.reserveBytes = 16 * 1024 * 1024;
  whombat.helper.tufRoot = ../../release-tools/fixtures/dev/pinned-root.json;
  whombat.network.outboundTcpPorts = [
    443
    4600
    8080
  ];
}
