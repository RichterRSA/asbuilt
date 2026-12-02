page 71011 "Parcel List"
{
    PageType = List;
    SourceTable = Parcel;
    Editable = false;

    layout
    {
        area(Content)
        {
            repeater(Group)
            {
                field("Tracking No."; Rec."Tracking No.") { }
            }
        }
    }

    actions
    {
        area(Processing)
        {
            action("Release Parcel")
            {
                Caption = 'Release Parcel';
                trigger OnAction()
                var
                    Parcel: Record Parcel;
                begin
                    CurrPage.SetSelectionFilter(Parcel);
                    Parcel.ModifyAll(Status, Parcel.Status::"In Transit");
                end;
            }
            action(Events)
            {
                Caption = 'Events';
                RunObject = codeunit "Parcel Notifier";
            }
        }
    }
}
